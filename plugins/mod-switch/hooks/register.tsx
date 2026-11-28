import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { ModEntry } from '../types'
import { pickLang, texts, type Texts } from './i18n'

// /mods              dialog: every plugin, Enter toggles, Esc closes
// /mods <id>         toggles <id> directly, no dialog
// /mods <id> --yes   the same, without the question for critical plugins
// status line        appends " · Mods ●●●" (green/red) to the existing output,
//                    installed plugins only, not the built-in ones

const PANE = 'mods'

// shape 'list-2': field isLocked → isBuiltin; lists stored by older versions are dropped.
const listAtom = atom({ plugin: 'mod-switch', key: 'list' } as const, [] as ModEntry[], { shape: 'list-2' })
const busyAtom = atom({ plugin: 'mod-switch', key: 'busy' } as const, '', { shape: 'busy-1' })
const messageAtom = atom({ plugin: 'mod-switch', key: 'message' } as const, '', { shape: 'message-1' })
const confirmAtom = atom({ plugin: 'mod-switch', key: 'confirm' } as const, '', { shape: 'confirm-1' })

const ANSI_GREEN = '\x1b[32m'
const ANSI_RED = '\x1b[31m'
const ANSI_RESET = '\x1b[0m'

// Set at session.start; English until then.
let t: Texts = texts('en')

/** Plugins whose disabling must be confirmed, with the reason. */
function critical(id: string): string | undefined {
  return id === 'cc-plugin-plugin-authoring@builtin' ? t.reasonPluginAuthoring : undefined
}

/** Display name: without the marketplace and without the built-in prefix. */
function label(p: ModEntry): string {
  return (p.id.split('@')[0] ?? p.id).replace(/^cc-plugin-/, '')
}

// The claude CLI, found once per load. No shell runs, so a shell alias or
// function named "claude" is never in the way.
let claudeBin: Promise<string> | undefined

function findClaude($: EngineInterface): Promise<string> {
  claudeBin ??= (async () => {
    const home = await $.env.get('HOME')
    const candidates = ['claude', ...(home ? [`${home}/.local/bin/claude`] : [])]
    for (const bin of candidates) {
      const ok = await $.process
        .run([bin, '--version'], { timeoutMs: 10_000 })
        .then(r => r.exitCode === 0)
        .catch(() => false)
      if (ok) return bin
    }
    claudeBin = undefined // try again next time
    throw new Error(t.noBinary)
  })()
  return claudeBin
}

async function claude($: EngineInterface, args: readonly string[]) {
  return $.process.run([await findClaude($), ...args])
}

async function refresh($: EngineInterface): Promise<ModEntry[]> {
  const r = await claude($, ['plugin', 'list', '--json'])
  if (r.exitCode !== 0) throw new Error((r.stderr || r.stdout).trim())
  // Parse from the first "[" in case anything is printed before it.
  const raw = JSON.parse(r.stdout.slice(r.stdout.indexOf('['))) as { id: string; enabled: boolean }[]
  const list = raw
    .filter(p => !p.id.startsWith('mod-switch@')) // mod-switch never switches itself off
    .map(p => ({ id: p.id, enabled: p.enabled, isBuiltin: p.id.endsWith('@builtin') }))
  await update($, listAtom, () => list)
  return list
}

function find(list: readonly ModEntry[], name: string): ModEntry | undefined {
  return list.find(
    p => p.id === name || p.id.startsWith(`${name}@`) || p.id.startsWith(`cc-plugin-${name}@`),
  )
}

/** Toggles, refreshes the list, then reloads the plugins. */
async function toggle($: EngineInterface, entry: ModEntry): Promise<string> {
  await update($, busyAtom, () => entry.id)
  try {
    const verb = entry.enabled ? 'disable' : 'enable'
    const r = await claude($, ['plugin', verb, entry.id, '--json'])
    if (r.exitCode !== 0) {
      // Read the list anyway, so the dot shows the real state.
      await refresh($).catch(() => undefined)
      return t.refused(verb, label(entry), (r.stderr || r.stdout).trim())
    }
    await refresh($)
    // Run outside the calling hook: $.command.run refuses inside one the session waits on.
    void $.clock.after(300, () => {
      $.command.run({ command: 'reload-plugins' }).catch(err => $.ui.log(t.reloadRefused(String(err))))
    })
    return t.toggled(label(entry), !entry.enabled)
  } catch (err) {
    return String(err instanceof Error ? err.message : err)
  } finally {
    await update($, busyAtom, () => '')
  }
}

/** One press in the dialog: critical plugins ask first. */
async function press($: EngineInterface, entry: ModEntry): Promise<void> {
  if ((await read($, busyAtom)) !== '') return
  const reason = critical(entry.id)
  if (entry.enabled && reason && (await read($, confirmAtom)) !== entry.id) {
    await update($, confirmAtom, () => entry.id)
    await update($, messageAtom, () => t.confirmPrompt(label(entry), reason))
    return
  }
  await update($, confirmAtom, () => '')
  const text = await toggle($, entry)
  await update($, messageAtom, () => text)
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    t = texts(
      pickLang(options.language, [
        await $.env.get('LC_ALL'),
        await $.env.get('LC_MESSAGES'),
        await $.env.get('LANG'),
      ]),
    )
    await $.command.register({ name: 'mods', description: t.commandDescription })
    // Don't block: the list follows, the status line redraws then.
    refresh($).catch(err => $.ui.log(`mod-switch: ${String(err)}`, { to: 'debug' }))
    return next(e)
  })

  on('command.run', { command: 'mods' }, async ($, e) => {
    const parts = e.args.trim().split(/\s+/).filter(Boolean)
    const name = parts.find(p => !p.startsWith('--'))
    if (name) {
      const list = await refresh($).catch(() => [] as ModEntry[])
      const entry = find(list, name)
      if (!entry) return { text: t.notFound(name), isTextDisplayOnly: true }
      const reason = critical(entry.id)
      const isConfirmed = parts.includes('--yes') || parts.includes('--ja')
      if (entry.enabled && reason && !isConfirmed) {
        return { text: t.confirmCommand(label(entry), reason, name), isTextDisplayOnly: true }
      }
      return { text: await toggle($, entry), isTextDisplayOnly: true }
    }
    await update($, messageAtom, () => '')
    await update($, confirmAtom, () => '')
    refresh($).catch(err => update($, messageAtom, () => String(err instanceof Error ? err.message : err)))
    await $.ui.open({ id: PANE, title: t.paneTitle, focus: true, closeOnEscape: true })
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, listAtom)
    const busy = await read($, busyAtom)
    const message = await read($, messageAtom)
    const confirm = await read($, confirmAtom)
    const installed = list.filter(p => !p.isBuiltin)
    const builtin = list.filter(p => p.isBuiltin)
    const isWarning = message.startsWith('⚠')
    let isFirst = true

    const row = (p: ModEntry) => {
      const source = p.id.split('@')[1] ?? ''
      const autoFocus = isFirst ? true : undefined
      isFirst = false
      return (
        <Button key={p.id} plain autoFocus={autoFocus} onPress={() => void press($, p)}>
          <Text color={p.enabled ? 'success' : 'error'}>●</Text> {label(p)}
          <Text dimColor>{busy === p.id ? '  …' : p.isBuiltin ? '' : `  @${source}`}</Text>
          {confirm === p.id && <Text color="warning">{t.confirmTag}</Text>}
        </Button>
      )
    }

    return (
      <Box flexDirection="column">
        <Text dimColor>{t.help}</Text>
        {list.length === 0 && message === '' && <Text dimColor>{t.loading}</Text>}
        {installed.map(row)}
        {builtin.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text dimColor>{t.builtinGroup}</Text>
            {builtin.map(row)}
          </Box>
        )}
        {message !== '' && (
          <Box marginTop={1}>
            <Text color={isWarning ? 'warning' : undefined} dimColor={!isWarning}>
              {message}
            </Text>
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const installed = (await read($, listAtom)).filter(p => !p.isBuiltin)
    if (installed.length === 0) return next(e)
    const dots = installed.map(p => `${p.enabled ? ANSI_GREEN : ANSI_RED}●${ANSI_RESET}`).join('')
    const base = e.props.text ?? ''
    const text = base ? `${base} · Mods ${dots}` : `Mods ${dots}`
    return next({ ...e, props: { ...e.props, text } })
  })
}
