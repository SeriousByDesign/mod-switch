import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions, Register, Timer } from 'claude-code'

import type { ModEntry } from '../types'
import { pickLang, texts, type Texts } from './i18n'

// /mods              dialog: every mod, Enter toggles, Esc closes
// /mods <id>         toggles <id> directly, no dialog
// /mods <id> --yes   the same, without the question for critical plugins
// /mods set          lists mod-switch's options with their allowed values
// /mods set k=v      sets option k (only values plugin.json allows), reloads
// /mods style v      short for /mods set statusStyle=v
// status line        appends " · Mods ●●●" (green/red) or " · Mods 3/5" to the
//                    existing output, installed mods only, not the built-in
//                    ones; userConfig.statusStyle picks dots, count or auto

const PANE = 'mods'

// shape 'list-3': mods only, no other plugins; lists stored by older versions are dropped.
const listAtom = atom({ plugin: 'mod-switch', key: 'list' } as const, [] as ModEntry[], { shape: 'list-3' })
// True once a list read has succeeded: an empty list is then empty, not still loading.
// Its shape moves on with the list's: a dropped list is not loaded either.
const loadedAtom = atom({ plugin: 'mod-switch', key: 'loaded' } as const, false, { shape: 'loaded-3' })
const busyAtom = atom({ plugin: 'mod-switch', key: 'busy' } as const, '', { shape: 'busy-1' })
const messageAtom = atom({ plugin: 'mod-switch', key: 'message' } as const, '', { shape: 'message-1' })
const confirmAtom = atom({ plugin: 'mod-switch', key: 'confirm' } as const, '', { shape: 'confirm-1' })

const ANSI_GREEN = '\x1b[32m'
const ANSI_RED = '\x1b[31m'
const ANSI_YELLOW = '\x1b[33m'
const ANSI_RESET = '\x1b[0m'

// statusStyle auto: dots up to this many installed plugins, the count above.
const AUTO_DOTS_MAX = 8

/** Status line summary: one dot per plugin (● on, ○ off: readable without colour), or enabled/installed. */
function summary(installed: ModEntry[], style: unknown): string {
  const useDots = style === 'dots' || (style !== 'count' && installed.length <= AUTO_DOTS_MAX)
  if (useDots) return installed.map(p => (p.enabled ? `${ANSI_GREEN}●` : `${ANSI_RED}○`) + ANSI_RESET).join('')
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
  return labelOf(p.id)
}

function labelOf(id: string): string {
  return clean((id.split('@')[0] ?? id).replace(/^cc-plugin-/, ''))
}

// Terminal escape sequences (CSI such as ESC[31m, OSC up to BEL or ESC \), then
// any C0/C1 control character left.
const CONTROLS =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u009b[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[\u0000-\u001f\u007f-\u009f]/g

/**
 * Text from a plugin's manifest, fit to draw: without escape sequences or
 * control characters, so an id can't color or move the terminal. For display
 * only: the CLI always gets the id as it reported it.
 */
function clean(text: string): string {
  return text.replace(CONTROLS, '')
}

// The claude CLI, found once per load: the running Claude Code's own
// executable when the session makes it known, else "claude" on PATH, else
// ~/.local/bin/claude. No shell runs, so a shell alias or function named
// "claude" is never in the way.
let claudeBin: Promise<string> | undefined

function findClaude($: EngineInterface): Promise<string> {
  claudeBin ??= (async () => {
    const own = await runningClaude($)
    if (own) return found($, own)
    const home = await $.env.get('HOME')
    const candidates = ['claude', ...(home ? [`${home}/.local/bin/claude`] : [])]
    for (const bin of candidates) {
      const ok = await $.process
        .run([bin, '--version'], { timeoutMs: 10_000 })
        .then(r => r.exitCode === 0)
        .catch(() => false)
      if (ok) return found($, bin)
    }
    claudeBin = undefined // try again next time
    throw new Error(t.noBinary)
  })()
  return claudeBin
}

function found($: EngineInterface, bin: string): string {
  $.ui.log(`mod-switch: claude CLI ${bin}`, { to: 'debug' })
  return bin
}

/**
 * The executable this session runs on, from CLAUDE_CODE_EXECPATH: only when
 * it answers --version with the session's own version, so a path inherited
 * from another Claude Code installation is passed over.
 */
async function runningClaude($: EngineInterface): Promise<string | undefined> {
  const path = await $.env.get('CLAUDE_CODE_EXECPATH')
  if (!path) return undefined
  const version = await $.session.version().then(v => v.version, () => undefined)
  if (!version) return undefined
  const r = await $.process.run([path, '--version'], { timeoutMs: 10_000 }).catch(() => undefined)
  return r?.exitCode === 0 && r.stdout.trim().split(/\s+/)[0] === version ? path : undefined
}

// Every plugin CLI call ends by then: a hanging call rejects instead of holding busy.
const CLI_TIMEOUT_MS = 25_000

// Every CLI call is an argv array run without a shell: no quoting, no
// expansion. User input only picks among ids the CLI itself returned.
async function claude($: EngineInterface, args: readonly string[], stdin?: string) {
  return $.process.run([await findClaude($), ...args], {
    timeoutMs: CLI_TIMEOUT_MS,
    ...(stdin === undefined ? {} : { stdin }),
  })
}

/**
 * The JSON value in a CLI's output, checked against its expected shape. Text
 * may come before it: each "[" (or "{") is tried from the left, and the first
 * one from which the rest parses and has the shape wins. Anything else throws
 * one clear error instead of a parse error or a wrongly typed value.
 */
function parseCliJson<T>(stdout: string, open: '[' | '{', isT: (v: unknown) => v is T, what: string): T {
  for (let i = stdout.indexOf(open); i !== -1; i = stdout.indexOf(open, i + 1)) {
    let value: unknown
    try {
      value = JSON.parse(stdout.slice(i))
    } catch {
      continue
    }
    if (isT(value)) return value
  }
  throw new Error(t.badCliOutput(what))
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** One plugin as `claude plugin list --json` reports it; built-in ones have no folder. */
type ReportedPlugin = { id: string; enabled: boolean; installPath?: string; readFromFolder?: string }

const isOptionalString = (v: unknown): v is string | undefined => v === undefined || typeof v === 'string'

function isPluginList(v: unknown): v is ReportedPlugin[] {
  return (
    Array.isArray(v) &&
    v.every(
      p =>
        isObject(p) &&
        typeof p.id === 'string' &&
        typeof p.enabled === 'boolean' &&
        isOptionalString(p.installPath) &&
        isOptionalString(p.readFromFolder),
    )
  )
}

const isBuiltin = (p: ReportedPlugin) => p.id.endsWith('@builtin')

/** Whether a hooks.json's text names a hooks module: what makes a plugin a mod. */
function namesModule(hooksJson: string): boolean {
  try {
    const value: unknown = JSON.parse(hooksJson)
    return isObject(value) && Array.isArray(value.modules) && value.modules.length > 0
  } catch {
    return false
  }
}

/**
 * Whether a plugin belongs in the list: built-in ones always, others when they
 * are mods. One whose files can't be read stays in, so a mod never vanishes
 * without a word; one the CLI reports no folder for can't be a mod.
 */
async function isListed($: EngineInterface, p: ReportedPlugin): Promise<boolean> {
  if (isBuiltin(p)) return true
  const folder = p.readFromFolder || p.installPath
  if (!folder) return false
  const path = `${folder}/hooks/hooks.json`
  const text = await $.fs.read(path).catch(() => undefined)
  if (text !== undefined) return namesModule(text)
  const isFolderReadable = await $.fs.list(folder).then(() => true, () => false)
  return !isFolderReadable || (await $.fs.exists(path).catch(() => true))
}

const marketplace = (p: ModEntry) => p.id.split('@')[1] ?? ''

/** The list's order: mods by marketplace, then name; built-in plugins after them, as the CLI has them. */
function byMarketplaceAndName(a: ModEntry, b: ModEntry): number {
  if (a.isBuiltin || b.isBuiltin) return Number(a.isBuiltin) - Number(b.isBuiltin)
  return marketplace(a).localeCompare(marketplace(b), 'en') || label(a).localeCompare(label(b), 'en')
}

/** The mods among the plugins the CLI reports now, and the built-in plugins, in order; stores nothing. */
async function readList($: EngineInterface): Promise<ModEntry[]> {
  const r = await claude($, ['plugin', 'list', '--json'])
  if (r.exitCode !== 0) throw new Error((r.stderr || r.stdout).trim())
  const plugins = parseCliJson(r.stdout, '[', isPluginList, 'plugin list')
    .filter(p => !p.id.startsWith('mod-switch@')) // mod-switch never switches itself off
  const listed = await Promise.all(plugins.map(p => isListed($, p)))
  return plugins
    .filter((_, i) => listed[i])
    .map(p => ({ id: p.id, enabled: p.enabled, isBuiltin: isBuiltin(p) }))
    .sort(byMarketplaceAndName)
}

// Counts stored lists, so a background read can tell that a newer one landed while it ran.
let listWrites = 0

async function storeList($: EngineInterface, list: ModEntry[]): Promise<void> {
  listWrites++
  await update($, listAtom, () => list)
  await update($, loadedAtom, () => true)
}

/** Reads the plugin list and stores it for the dialog and the status line. */
async function refresh($: EngineInterface): Promise<ModEntry[]> {
  const list = await readList($)
  await storeList($, list)
  return list
}

// ---- options (userConfig from plugin.json) ----

const SELF = 'mod-switch'

type OptionRow = { key: string; value: string; options: readonly string[] }

type ConfigureInfo = { inputs?: Record<string, unknown>; choices?: Record<string, string[]> }

function isConfigureInfo(v: unknown): v is ConfigureInfo {
  if (!isObject(v)) return false
  if (v.inputs !== undefined && !isObject(v.inputs)) return false
  if (v.choices === undefined) return true
  return (
    isObject(v.choices) &&
    Object.values(v.choices).every(o => Array.isArray(o) && o.every(x => typeof x === 'string'))
  )
}

/**
 * An option's value as shown and compared: the stored one when it is allowed,
 * else the one in effect (register's options: the declared default when
 * unset), so an unset option never reads "undefined" or blank.
 */
function shown(value: unknown, allowed: readonly string[], inEffect: unknown): string {
  if (typeof value === 'string' && allowed.includes(value)) return value
  if (typeof inEffect === 'string' && allowed.includes(inEffect)) return inEffect
  return ''
}

/** mod-switch's options: from the settings rows, else from the CLI; values through shown(). */
async function readOptions($: EngineInterface, inEffect: PluginOptions): Promise<OptionRow[]> {
  const rows = await $.config.list().catch(() => [])
  const own = rows
    .filter(r => r.key.startsWith(`${SELF}.`) && r.options)
    .map(r => {
      const key = r.key.slice(SELF.length + 1)
      const options = r.options ?? []
      return { key, value: shown(r.value, options, inEffect[key]), options }
    })
  if (own.length > 0) return own
  const r = await claude($, ['plugin', 'configure', SELF, '--json'])
  if (r.exitCode !== 0) throw new Error((r.stderr || r.stdout).trim())
  const info = parseCliJson(r.stdout, '{', isConfigureInfo, 'plugin configure')
  return Object.entries(info.choices ?? {}).map(([key, options]) => ({
    key,
    value: shown(info.inputs?.[key], options, inEffect[key]),
    options,
  }))
}

/**
 * Writes one option through the settings. A refusal there is final; only when
 * the settings can't take the key at all (the call rejects) does the CLI write
 * it. Undefined when written, else the reason.
 */
async function writeOption($: EngineInterface, key: string, value: string): Promise<string | undefined> {
  const viaConfig = await $.config
    .set({ key: `${SELF}.${key}`, value })
    .catch((err: unknown) => ({ error: String(err instanceof Error ? err.message : err) }))
  if ('deny' in viaConfig && viaConfig.deny !== undefined) return String(viaConfig.deny)
  if (!('error' in viaConfig)) return undefined
  // A CLI that times out or is missing rejects: told as a reason like a failed exit.
  const r = await claude($, ['plugin', 'configure', SELF, '--values-stdin'], JSON.stringify({ [key]: value })).catch(reason)
  if (typeof r === 'string') return r
  return r.exitCode === 0 ? undefined : reason((r.stderr || r.stdout).trim() || viaConfig.error)
}

function listOptions(rows: readonly OptionRow[]): string {
  if (rows.length === 0) return t.noOptions
  const width = Math.max(...rows.map(r => r.key.length))
  const lines = rows.map(r => `  ${r.key.padEnd(width)}  ${r.value.padEnd(6)}  (${r.options.join(' | ')})`)
  return [t.optionsHeader, ...lines].join('\n')
}

/** What /mods set was given: nothing (list), an option and maybe a value, or words too many. */
type SetArgs = { list: true } | { key: string; value?: string } | { extra: string }

/**
 * key=value (split at the first "=", so the value keeps any later one; spaces
 * around "=" allowed) or key value. Any further word is reported, not dropped.
 */
function parseSetArgs(args: readonly string[]): SetArgs {
  if (args.length === 0) return { list: true }
  const joined = args.join(' ')
  const at = joined.indexOf('=')
  if (at === -1) {
    const [key = '', value, ...rest] = args
    return rest.length > 0 ? { extra: rest.join(' ') } : { key, value }
  }
  const words = (text: string) => text.split(/\s+/).filter(Boolean)
  const [key = '', ...keyRest] = words(joined.slice(0, at))
  const [value, ...valueRest] = words(joined.slice(at + 1))
  const extra = [...keyRest, ...valueRest]
  return extra.length > 0 ? { extra: extra.join(' ') } : { key, value }
}

/** The option /mods set was given, as typed: for a message, never for a lookup. */
function optionName(args: readonly string[]): string {
  const parsed = parseSetArgs(args)
  return 'key' in parsed && parsed.key ? parsed.key : 'set'
}

/** /mods set [key=value | key value]. */
async function setOption($: EngineInterface, args: readonly string[], inEffect: PluginOptions): Promise<string> {
  const parsed = parseSetArgs(args)
  if ('extra' in parsed) return t.extraWords(parsed.extra)
  let rows: OptionRow[]
  try {
    rows = await readOptions($, inEffect)
  } catch (err) {
    // A read failure, told as one: never as "<option> not changed".
    return t.optionsUnreadable(reason(err))
  }
  if ('list' in parsed) return listOptions(rows)
  const { key: rawKey, value: rawValue } = parsed
  const row = rows.find(r => r.key.toLowerCase() === rawKey.toLowerCase())
  if (!row) return t.unknownOption(rawKey, rows.map(r => r.key).join(', '))
  const allowed = row.options.join(' | ')
  if (!rawValue) return t.missingValue(row.key, allowed)
  const value = row.options.find(o => o.toLowerCase() === rawValue.toLowerCase())
  if (!value) return t.badValue(row.key, rawValue, allowed)
  if (value === row.value) return t.optionUnchanged(row.key, value)
  const refused = await writeOption($, row.key, value)
  if (refused !== undefined) return t.optionRefused(row.key, refused)
  reloadSoon($)
  return t.optionSet(row.key, value)
}

// The one reload waiting to run: toggles in quick succession share it.
let reloadTimer: Timer | undefined

/**
 * Reloads outside the calling hook ($.command.run refuses inside one the
 * session waits on), 300 ms after the last request.
 */
function reloadSoon($: EngineInterface) {
  reloadTimer?.cancel()
  reloadTimer = $.clock.after(300, () => {
    reloadTimer = undefined
    $.command.run({ command: 'reload-plugins' }).catch(err => reportReloadRefused($, err))
  })
}

// ---- outside changes: plugins enabled or disabled elsewhere ----

// The one list read waiting to run: a burst of settings writes shares it.
let syncTimer: Timer | undefined

/**
 * Reads the list again 500 ms after the last settings change, so the status
 * line shows plugins switched by /plugin, a shell or another session.
 */
function syncSoon($: EngineInterface) {
  syncTimer?.cancel()
  syncTimer = $.clock.after(500, () => {
    syncTimer = undefined
    void backgroundRefresh($)
  })
}

/**
 * A list read nobody asked for. It stays out of a toggle's way (the toggle reads
 * the list itself), drops its result when a newer list landed meanwhile, and its
 * failure goes to the debug log, never to the person.
 */
async function backgroundRefresh($: EngineInterface): Promise<void> {
  try {
    if ((await read($, busyAtom)) !== '') return
    const before = listWrites
    const list = await readList($)
    if ((await read($, busyAtom)) !== '' || listWrites !== before) return
    await storeList($, list)
  } catch (err) {
    $.ui.log(`mod-switch: background refresh: ${String(err instanceof Error ? err.message : err)}`, { to: 'debug' })
  }
}

/**
 * A refused reload, shown where the person looks: the log, a toast that stays
 * longer than one for success, and the dialog's message line if it is open.
 */
async function reportReloadRefused($: EngineInterface, err: unknown) {
  const text = warning(t.reloadRefused(String(err instanceof Error ? err.message : err)))
  $.ui.log(text)
  $.ui.toast(text, { timeoutMs: 10_000 })
  await update($, messageAtom, () => text)
}

/** What /mods <name> names: one plugin, or the candidates (none, or several). */
type Match = { entry: ModEntry } | { candidates: readonly ModEntry[] }

/**
 * The plugin a typed name means, case ignored: a full id wins; else the name
 * before "@", with or without the built-in prefix. Never picks one of several.
 */
function find(list: readonly ModEntry[], name: string): Match {
  const typed = name.toLowerCase()
  const exact = list.filter(p => p.id.toLowerCase() === typed)
  const candidates =
    exact.length > 0
      ? exact
      : list.filter(p => {
          const id = p.id.toLowerCase()
          return id.startsWith(`${typed}@`) || id.startsWith(`cc-plugin-${typed}@`)
        })
  const [only] = candidates
  return candidates.length === 1 && only ? { entry: only } : { candidates }
}

/** One plugin's state as the CLI reports it now; throws what refresh throws. */
async function current($: EngineInterface, id: string): Promise<ModEntry | undefined> {
  return (await refresh($)).find(p => p.id === id)
}

/** Toggles a freshly read entry, refreshes the list, then reloads the plugins. The caller holds busy (exclusive). */
async function toggle($: EngineInterface, entry: ModEntry): Promise<string> {
  const verb = entry.enabled ? 'disable' : 'enable'
  const r = await claude($, ['plugin', verb, entry.id, '--json'])
  if (r.exitCode !== 0) {
    // Read the list anyway, so the dot shows the real state.
    await refresh($).catch(() => undefined)
    return t.refused(verb, label(entry), (r.stderr || r.stdout).trim())
  }
  // The change is made: a failed list read must neither skip the reload nor turn success into a warning.
  // The reload is asked for after the read, so it can't replace this module before the result is shown.
  await refresh($).catch(err => $.ui.log(`mod-switch: ${String(err)}`, { to: 'debug' }))
  reloadSoon($)
  return t.toggled(label(entry), !entry.enabled)
}

/**
 * Runs fn as the only toggle: claims busy in one compare-and-swap write, so
 * two presses, or a press and /mods <name>, can't both pass. Returns
 * { heldBy } without running fn while another toggle holds it. Errors become
 * warnings; busy is released in every case.
 */
async function exclusive(
  $: EngineInterface,
  id: string,
  fn: (mark: (id: string) => Promise<void>) => Promise<string>,
): Promise<string | { heldBy: string }> {
  let heldBy = ''
  await update($, busyAtom, holder => {
    heldBy = holder
    return holder === '' ? id : holder
  })
  if (heldBy !== '') return { heldBy }
  try {
    return await fn(async markId => void (await update($, busyAtom, () => markId)))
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

/** The text of an error or message, without "Error:" and without a leading ⚠: what follows a ⚠ text's colon. */
function reason(err: unknown): string {
  return warning(err).replace(/^⚠\s*/, '')
}

/**
 * One press in the dialog: critical plugins ask first. Success shows as a
 * toast, which fades by itself; a warning stays in the dialog until the next
 * press or until /mods opens it again.
 */
async function press($: EngineInterface, entry: ModEntry): Promise<void> {
  const text = await exclusive($, entry.id, async () => {
    // The row may be stale: decide from the plugin's state now.
    const now = await current($, entry.id)
    if (!now) return warning(t.notFound(label(entry)))
    const reason = critical(now.id)
    if (now.enabled && reason && (await read($, confirmAtom)) !== now.id) {
      await update($, confirmAtom, () => now.id)
      return t.confirmPrompt(label(now), reason)
    }
    await update($, confirmAtom, () => '')
    await update($, messageAtom, () => '')
    return toggle($, now)
  })
  if (typeof text !== 'string') return // another toggle runs: the press is dropped, as before
  if (text.startsWith('⚠')) await update($, messageAtom, () => text)
  else $.ui.toast(text)
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    t = texts(
      pickLang(options.language, [
        await $.env.get('LANGUAGE'),
        await $.env.get('LC_ALL'),
        await $.env.get('LC_MESSAGES'),
        await $.env.get('LANG'),
      ]),
    )
    await $.command.register({ name: 'mods', description: t.commandDescription })
    // State outlives a reload, a toggle cut off by one does not: start unlocked.
    await update($, busyAtom, () => '')
    await update($, confirmAtom, () => '')
    // Don't block: the list follows, the status line redraws then.
    refresh($).catch(err => $.ui.log(`mod-switch: ${String(err)}`, { to: 'debug' }))
    return next(e)
  })

  // enabledPlugins lives in the settings files: any change to them may have switched a plugin.
  // Observe only: the change itself always goes ahead.
  on('classic.ConfigChange', async ($, e, next) => {
    syncSoon($)
    return next(e)
  })

  on('command.run', { command: 'mods' }, async ($, e) => {
    const parts = e.args.trim().split(/\s+/).filter(Boolean)
    if (parts[0] === 'set' || parts[0] === 'style') {
      const args = parts[0] === 'style' ? ['statusStyle', ...parts.slice(1)] : parts.slice(1)
      const text = await setOption($, args, options).catch(err => t.optionRefused(optionName(args), reason(err)))
      return { text, isTextDisplayOnly: true }
    }
    const words = parts.filter(p => !p.startsWith('--'))
    if (words.length > 1) return { text: t.oneName(words.join(' ')), isTextDisplayOnly: true }
    const [name] = words
    if (name) {
      const isConfirmed = parts.includes('--yes')
      const text = await exclusive($, name, async mark => {
        // A failed read is reported as what it is (exclusive's catch): never as "not installed".
        const match = find(await refresh($), name)
        if (!('entry' in match)) {
          if (match.candidates.length === 0) return t.notFound(name)
          return t.ambiguous(name, match.candidates.map(p => clean(p.id)).join(', '))
        }
        const { entry } = match
        await mark(entry.id)
        const reason = critical(entry.id)
        if (entry.enabled && reason && !isConfirmed) return t.confirmCommand(label(entry), reason, name)
        return toggle($, entry)
      })
      return {
        text: typeof text === 'string' ? text : t.alreadyRunning(labelOf(text.heldBy)),
        isTextDisplayOnly: true,
      }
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
    const isLoaded = await read($, loadedAtom)
    const busy = await read($, busyAtom)
    const message = await read($, messageAtom)
    const confirm = await read($, confirmAtom)
    const installed = list.filter(p => !p.isBuiltin)
    const builtin = list.filter(p => p.isBuiltin)
    const isWarning = message.startsWith('⚠')
    let isFirst = true

    const row = (p: ModEntry) => {
      const source = clean(marketplace(p))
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
        {list.length === 0 && message === '' && <Text dimColor>{isLoaded ? t.noPlugins : t.loading}</Text>}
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
