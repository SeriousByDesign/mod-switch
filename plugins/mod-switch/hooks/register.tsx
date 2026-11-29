import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { ModEntry } from '../types'
import { pickLang, texts, type Texts } from './i18n'

// /mods              dialog: every plugin, Enter toggles, Esc closes
// /mods <id>         toggles <id> directly, no dialog
// /mods <id> --yes   the same, without the question for critical plugins
// /mods set          lists mod-switch's options with their allowed values
// /mods set k=v      sets option k (only values plugin.json allows), reloads
// /mods style v      short for /mods set statusStyle=v
// status line        appends " · Mods ●●●" (green/red) or " · Mods 3/5" to the
//                    existing output, installed plugins only, not the built-in
//                    ones; userConfig.statusStyle picks dots, count or auto

const PANE = 'mods'

// shape 'list-2': field isLocked → isBuiltin; lists stored by older versions are dropped.
const listAtom = atom({ plugin: 'mod-switch', key: 'list' } as const, [] as ModEntry[], { shape: 'list-2' })
const busyAtom = atom({ plugin: 'mod-switch', key: 'busy' } as const, '', { shape: 'busy-1' })
const messageAtom = atom({ plugin: 'mod-switch', key: 'message' } as const, '', { shape: 'message-1' })
const confirmAtom = atom({ plugin: 'mod-switch', key: 'confirm' } as const, '', { shape: 'confirm-1' })

const ANSI_GREEN = '\x1b[32m'
const ANSI_RED = '\x1b[31m'
const ANSI_YELLOW = '\x1b[33m'
const ANSI_RESET = '\x1b[0m'

// statusStyle auto: dots up to this many installed plugins, the count above.
const AUTO_DOTS_MAX = 8

/** Status line summary: one dot per plugin, or enabled/installed. */
function summary(installed: ModEntry[], style: unknown): string {
  const useDots = style === 'dots' || (style !== 'count' && installed.length <= AUTO_DOTS_MAX)
  if (useDots) return installed.map(p => `${p.enabled ? ANSI_GREEN : ANSI_RED}●${ANSI_RESET}`).join('')
  const enabled = installed.filter(p => p.enabled).length
  const color = enabled === installed.length ? ANSI_GREEN : enabled === 0 ? ANSI_RED : ANSI_YELLOW
  return `${color}${enabled}/${installed.length}${ANSI_RESET}`
}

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

async function claude($: EngineInterface, args: readonly string[], stdin?: string) {
  return $.process.run([await findClaude($), ...args], stdin === undefined ? undefined : { stdin })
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

// ---- options (userConfig from plugin.json) ----

const SELF = 'mod-switch'

type OptionRow = { key: string; value: string; options: readonly string[] }

/** mod-switch's options: from the settings rows, else from the CLI. */
async function readOptions($: EngineInterface): Promise<OptionRow[]> {
  const rows = await $.config.list().catch(() => [])
  const own = rows
    .filter(r => r.key.startsWith(`${SELF}.`) && r.options)
    .map(r => ({ key: r.key.slice(SELF.length + 1), value: String(r.value), options: r.options ?? [] }))
  if (own.length > 0) return own
  const r = await claude($, ['plugin', 'configure', SELF, '--json'])
  if (r.exitCode !== 0) throw new Error((r.stderr || r.stdout).trim())
  const info = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))) as {
    inputs?: Record<string, unknown>
    choices?: Record<string, string[]>
  }
  return Object.entries(info.choices ?? {}).map(([key, options]) => ({
    key,
    value: String(info.inputs?.[key] ?? ''),
    options,
  }))
}

/** Writes one option: through the settings, else through the CLI. Undefined when written. */
async function writeOption($: EngineInterface, key: string, value: string): Promise<string | undefined> {
  const viaConfig = await $.config
    .set({ key: `${SELF}.${key}`, value })
    .then(r => ('deny' in r && r.deny ? String(r.deny) : undefined), err => String(err))
  if (viaConfig === undefined) return undefined
  const r = await claude($, ['plugin', 'configure', SELF, '--values-stdin'], JSON.stringify({ [key]: value }))
  return r.exitCode === 0 ? undefined : (r.stderr || r.stdout).trim() || viaConfig
}

function listOptions(rows: readonly OptionRow[]): string {
  if (rows.length === 0) return t.noOptions
  const width = Math.max(...rows.map(r => r.key.length))
  const lines = rows.map(r => `  ${r.key.padEnd(width)}  ${r.value.padEnd(6)}  (${r.options.join(' | ')})`)
  return [t.optionsHeader, ...lines].join('\n')
}

/** /mods set [key=value | key value]. */
async function setOption($: EngineInterface, args: readonly string[]): Promise<string> {
  const rows = await readOptions($)
  if (args.length === 0) return listOptions(rows)
  const joined = args.join(' ')
  const [rawKey = '', rawValue] = joined.includes('=') ? joined.split('=', 2).map(s => s.trim()) : args
  const row = rows.find(r => r.key.toLowerCase() === rawKey.toLowerCase())
  if (!row) return t.unknownOption(rawKey, rows.map(r => r.key).join(', '))
  const allowed = row.options.join(' | ')
  if (!rawValue) return t.missingValue(row.key, allowed)
  const value = row.options.find(o => o.toLowerCase() === rawValue.toLowerCase())
  if (!value) return t.badValue(row.key, rawValue, allowed)
  if (value === row.value) return t.optionUnchanged(row.key, value)
  const refused = await writeOption($, row.key, value)
  if (refused) return t.optionRefused(row.key, refused)
  reloadSoon($)
  return t.optionSet(row.key, value)
}

/** Reloads outside the calling hook: $.command.run refuses inside one the session waits on. */
function reloadSoon($: EngineInterface) {
  void $.clock.after(300, () => {
    $.command.run({ command: 'reload-plugins' }).catch(err => $.ui.log(t.reloadRefused(String(err))))
  })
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
    reloadSoon($)
    return t.toggled(label(entry), !entry.enabled)
  } catch (err) {
    return warning(err)
  } finally {
    await update($, busyAtom, () => '')
  }
}

/** An error as a dialog warning: every warning starts with "⚠". */
function warning(err: unknown): string {
  const text = String(err instanceof Error ? err.message : err)
  return text.startsWith('⚠') ? text : `⚠ ${text}`
}

/**
 * One press in the dialog: critical plugins ask first. Success shows as a
 * toast, which fades by itself; a warning stays in the dialog until the next
 * press or until /mods opens it again.
 */
async function press($: EngineInterface, entry: ModEntry): Promise<void> {
  if ((await read($, busyAtom)) !== '') return
  const reason = critical(entry.id)
  if (entry.enabled && reason && (await read($, confirmAtom)) !== entry.id) {
    await update($, confirmAtom, () => entry.id)
    await update($, messageAtom, () => t.confirmPrompt(label(entry), reason))
    return
  }
  await update($, confirmAtom, () => '')
  await update($, messageAtom, () => '')
  const text = await toggle($, entry)
  if (text.startsWith('⚠')) await update($, messageAtom, () => text)
  else $.ui.toast(text)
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
    if (parts[0] === 'set' || parts[0] === 'style') {
      const args = parts[0] === 'style' ? ['statusStyle', ...parts.slice(1)] : parts.slice(1)
      const text = await setOption($, args).catch(err => t.optionRefused(args[0] ?? 'set', String(err)))
      return { text, isTextDisplayOnly: true }
    }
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
    refresh($).catch(err => update($, messageAtom, () => warning(err)))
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
    const mods = summary(installed, options.statusStyle)
    const base = e.props.text ?? ''
    const text = base ? `${base} · Mods ${mods}` : `Mods ${mods}`
    return next({ ...e, props: { ...e.props, text } })
  })
}
