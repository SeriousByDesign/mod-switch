import { expect, mock, test, type Engine } from 'claude-code/testing'
import type { CommandRunInput, ConfigRow, On, ProcessRunResult } from 'claude-code'

import { pickLang } from '../hooks/i18n'

// A plugin as the fake CLI reports it. installPath is /p/<id> when not given, and
// left out of the report when null, as it always is for @builtin.
type FakePlugin = { id: string; enabled: boolean; installPath?: string | null; readFromFolder?: string }

// A fake `claude` CLI beneath mod-switch: plugin list/enable/disable over an
// in-memory plugin set, with switches for hanging, failing and a missing binary.
type World = {
  plugins: FakePlugin[]
  hooksJson: Map<string, string | null> // folder → its hooks/hooks.json, null when it has none; a mod's when not named
  unreadable: Set<string> // paths that can't be read: a folder, or one hooks.json
  calls: string[][]
  timeouts: (number | undefined)[]
  hang: Set<string> // sub-commands that hang: answered as the engine's timeout rejection
  stall: Set<string> // sub-commands that never answer: a call cut off by a reload
  slow: Set<string> // sub-commands that wait for release() before answering
  release: () => void
  released: Promise<void>
  fail: Map<string, string> // sub-command → stderr, exit 1
  missing: boolean
  slowListAfterToggle?: boolean // list reads after a toggle wait for release()
  failListAfterToggle?: string // stderr for every list read after the first enable/disable
  reloads: number
  logs: string[]
  refuseReload?: string
  listOut?: string // raw stdout of plugin list, instead of the plugins as JSON
  configureOut?: string // raw stdout of plugin configure --json
  lang?: string
  snapshotNextList?: boolean // the next list read answers on release() with the plugins as they were when asked
  language?: string // LANGUAGE
  lcAll?: string
  lcMessages?: string
  execPath?: string // CLAUDE_CODE_EXECPATH, unset when absent
  bins: string[] // argv[0] of every call
  versions: Map<string, string> // binary → its --version output; '2.1' otherwise
  sessionVersion?: string // what $.session.version() answers; rejects when absent
}

function world(over: Partial<World> = {}): World {
  let release = () => {}
  const released = new Promise<void>(r => (release = r))
  return {
    hooksJson: new Map(),
    unreadable: new Set(),
    slow: new Set(),
    release,
    released,
    plugins: [
      { id: 'alpha@market', enabled: true },
      { id: 'beta@market', enabled: false },
      { id: 'mod-switch@market', enabled: true },
      { id: 'cc-plugin-plugin-authoring@builtin', enabled: true },
    ],
    calls: [],
    timeouts: [],
    hang: new Set(),
    stall: new Set(),
    fail: new Map(),
    missing: false,
    reloads: 0,
    logs: [],
    bins: [],
    versions: new Map(),
    ...over,
  }
}

// What the fake CLI answers a process.run with: a result, or the engine's refusal.
type Answer = { value: ProcessRunResult } | { deny: string }

const exited = (exitCode: number, stdout: string, stderr: string): Answer => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
})
const ok = (stdout: string) => exited(0, stdout, '')

// /mods <args> as the person types it in the main screen.
const mods = (args: string): CommandRunInput => ({
  command: 'mods',
  args,
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
})

const MOD_HOOKS = '{"modules": ["./register.tsx"]}'

/** The fake plugins as `claude plugin list --json` prints them. */
function reported(plugins: readonly FakePlugin[]): string {
  return JSON.stringify(
    plugins.map(({ installPath, ...p }) => {
      const path = installPath === undefined && !p.id.endsWith('@builtin') ? `/p/${p.id}` : installPath
      return path ? { ...p, installPath: path } : p
    }),
  )
}

function engine(on: On, w: World) {
  mock.env(on, {
    HOME: '/home/t',
    LANG: w.lang ?? 'en_US.UTF-8',
    ...(w.language !== undefined ? { LANGUAGE: w.language } : {}),
    ...(w.lcAll !== undefined ? { LC_ALL: w.lcAll } : {}),
    ...(w.lcMessages !== undefined ? { LC_MESSAGES: w.lcMessages } : {}),
    ...(w.execPath ? { CLAUDE_CODE_EXECPATH: w.execPath } : {}),
  })
  on('session.version', () => {
    if (w.sessionVersion === undefined) throw new Error('no version')
    return { value: { version: w.sessionVersion } }
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.log', (_, e) => {
    w.logs.push(e.text)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('classic.ConfigChange', () => ({}) as never) // the settings change goes ahead
  const folderOf = (path: string) => path.replace(/\/hooks\/hooks\.json$/, '')
  const hooksJsonAt = (path: string) => {
    const text = w.hooksJson.get(folderOf(path))
    return text === undefined ? MOD_HOOKS : text
  }
  on('fs.read', (_, e) => {
    const text = hooksJsonAt(e.path)
    if (w.unreadable.has(folderOf(e.path)) || w.unreadable.has(e.path)) return { deny: 'EACCES' }
    return text === null ? { deny: 'ENOENT' } : { value: text }
  })
  on('fs.list', (_, e) => (w.unreadable.has(e.path) ? { deny: 'EACCES' } : { value: [] }))
  on('fs.exists', (_, e) => ({ value: !w.unreadable.has(folderOf(e.path)) && hooksJsonAt(e.path) !== null }))
  on('process.run', (_, e) => {
    const [bin = '', ...args] = e.argv
    w.bins.push(bin)
    w.calls.push([...args])
    w.timeouts.push(e.init?.timeoutMs)
    if (args[0] === '--version')
      return w.missing ? exited(127, '', 'nope') : ok(w.versions.get(bin) ?? '2.1')
    const sub = args[1] ?? ''
    if (w.stall.has(sub)) return new Promise<never>(() => {})
    if (sub === 'list' && w.snapshotNextList) {
      w.snapshotNextList = false
      const then = answer(w, args, e.init?.timeoutMs)
      return w.released.then(() => then)
    }
    const afterToggle = w.calls.slice(0, -1).some(c => c[1] === 'enable' || c[1] === 'disable')
    if (sub === 'list' && afterToggle && w.slowListAfterToggle)
      return w.released.then(() => answer(w, args, e.init?.timeoutMs))
    if (w.slow.has(sub)) return w.released.then(() => answer(w, args, e.init?.timeoutMs))
    return answer(w, args, e.init?.timeoutMs)
  })
  on('command.run', { command: 'reload-plugins' }, () => {
    w.reloads++
    // The engine rejects $.command.run (past a Stop, at a host limit): the stand-in throws.
    if (w.refuseReload) throw new Error(w.refuseReload)
    return {}
  })
}

function answer(w: World, args: string[], timeoutMs: number | undefined): Answer {
  {
    const sub = args[1] ?? ''
    if (w.hang.has(sub)) return { deny: `timed out after ${timeoutMs} ms` }
    const toggled = w.calls.some(c => c[1] === 'enable' || c[1] === 'disable')
    if (sub === 'list' && toggled && w.failListAfterToggle !== undefined)
      return exited(1, '', w.failListAfterToggle)
    const err = w.fail.get(sub)
    if (err !== undefined) return exited(1, '', err)
    if (sub === 'list') return ok(w.listOut ?? reported(w.plugins))
    if (sub === 'configure' && args.includes('--json') && w.configureOut !== undefined) return ok(w.configureOut)
    if (sub === 'enable' || sub === 'disable') {
      const p = w.plugins.find(x => x.id === args[2])
      if (p) p.enabled = sub === 'enable'
      return ok('{}')
    }
    return ok('')
  }
}

const PANE = {
  plugin: 'mod-switch',
  component: 'Pane',
  requestId: 'mods',
  surface: 'terminal',
  props: {
    title: 'Mods',
    isFocused: true,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const toggles = (w: World) => w.calls.filter(c => c[1] === 'enable' || c[1] === 'disable')

async function start($: Engine) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
}

// ---- CLI calls time out ----

test('every plugin CLI call carries a timeout of at most 25 s', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await $.command.run(mods('beta'))
  await clock.advance(1000)
  const pluginCalls = w.calls.map((c, i) => [c, w.timeouts[i]] as const).filter(([c]) => c[0] === 'plugin')
  expect(pluginCalls.length).toBeGreaterThan(0)
  for (const [, ms] of pluginCalls) expect(ms).toBe(25_000)
})

test('a hanging enable ends with a warning and the next Enter toggles again', async ($, on) => {
  const w = world({ hang: new Set(['enable']) })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'beta@market' })
  expect((await ui.find({ type: 'Text', text: /^⚠ .*timed out/ }))?.text).toBeDefined()
  w.hang.clear()
  await ui.press({ key: 'beta@market' })
  expect(toggles(w).length).toBe(2)
  expect(w.plugins.find(p => p.id === 'beta@market')?.enabled).toBe(true)
  await ui.unmount()
})

// ---- a fresh session starts unlocked ----

test('a session start after a toggle was cut off clears busy and confirm', async ($, on) => {
  const w = world({ stall: new Set(['enable']) })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  void ui.press({ key: 'beta@market' }) // never resolves: busy stays set
  await clock.advance(0)
  expect((await ui.find({ type: 'Text', text: /…/ }))?.text).toBeDefined()
  await ui.unmount()

  w.stall.clear()
  await start($) // a reload runs session.start again
  await clock.advance(0)
  const ui2 = await $.ui.mount(PANE)
  await ui2.press({ key: 'beta@market' })
  expect(toggles(w).length).toBe(2) // the cut-off call and the new one
  expect(w.plugins.find(p => p.id === 'beta@market')?.enabled).toBe(true)
  await ui2.unmount()
})

test('a session start clears a pending confirmation', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'cc-plugin-plugin-authoring@builtin' })
  expect((await ui.find({ type: 'Text', text: /⚠ confirm/ }))?.text).toBeDefined()
  await ui.unmount()
  await start($)
  await clock.advance(0)
  const ui2 = await $.ui.mount(PANE)
  expect(await ui2.find({ type: 'Text', text: /⚠ confirm/ })).toBeUndefined()
  await ui2.unmount()
})

// ---- /mods <name> reports real CLI errors ----

test('/mods <name> with claude missing shows noBinary, not "not found"', async ($, on) => {
  const w = world({ missing: true })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const { text } = await $.command.run(mods('beta'))
  expect(text).toContain('claude CLI not found')
  expect(text).not.toContain('No installed mod')
  expect(toggles(w).length).toBe(0)
})

test('/mods <name> with a failing plugin list shows the CLI error, not "not found"', async ($, on) => {
  const w = world({ fail: new Map([['list', 'marketplace cache corrupt']]) })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const { text } = await $.command.run(mods('beta'))
  expect(text).toBe('⚠ marketplace cache corrupt')
  expect(toggles(w).length).toBe(0)
})

test('/mods <name> for an unknown plugin still says "not found"', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const { text } = await $.command.run(mods('gamma'))
  expect(text).toContain('No installed mod “gamma”')
})

// ---- one toggle at a time ----

test('two Enters at once on one entry make exactly one enable/disable call', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  await Promise.all([ui.press({ key: 'beta@market' }), ui.press({ key: 'beta@market' })])
  await clock.advance(1000)
  expect(toggles(w).length).toBe(1)
  expect(w.plugins.find(p => p.id === 'beta@market')?.enabled).toBe(true)
  await ui.unmount()
})

test('a second Enter while a toggle runs is dropped', async ($, on) => {
  const w = world({ slow: new Set(['enable']) })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  const first = ui.press({ key: 'beta@market' })
  await clock.advance(0)
  await ui.press({ key: 'beta@market' })
  w.release()
  await first
  await clock.advance(1000)
  expect(toggles(w).length).toBe(1)
  await ui.unmount()
})

test('/mods <name> while a dialog toggle runs makes no CLI toggle and says so', async ($, on) => {
  const w = world({ slow: new Set(['enable']) })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  const first = ui.press({ key: 'beta@market' })
  await clock.advance(0)
  const { text } = await $.command.run(mods('alpha'))
  expect(text).toBe('⚠ beta is being switched right now. Try again in a moment.')
  w.release()
  await first
  await clock.advance(1000)
  expect(toggles(w)).toEqual([['plugin', 'enable', 'beta@market', '--json']])
  await ui.unmount()
})

// ---- the verb follows the plugin's current state ----

test('a stale row toggles from the current state, not the drawn one', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE) // beta drawn as disabled
  w.plugins.find(p => p.id === 'beta@market')!.enabled = true // enabled meanwhile, outside mod-switch
  await ui.press({ key: 'beta@market' })
  expect(toggles(w)).toEqual([['plugin', 'disable', 'beta@market', '--json']])
  expect(w.plugins.find(p => p.id === 'beta@market')?.enabled).toBe(false)
  await ui.unmount()
})

test('a row for a plugin removed meanwhile toggles nothing and warns', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  w.plugins = w.plugins.filter(p => p.id !== 'beta@market')
  await ui.press({ key: 'beta@market' })
  expect(toggles(w).length).toBe(0)
  expect((await ui.find({ type: 'Text', text: /^⚠ No installed mod “beta”/ }))?.text).toBeDefined()
  await ui.unmount()
})

// ---- reload and success survive a failed list read; one reload ----

test('a successful toggle reloads and reports success although the list read after it fails', async ($, on) => {
  const w = world({ failListAfterToggle: 'list broke' })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const { text } = await $.command.run(mods('beta'))
  expect(text).toBe('beta enabled, reloading plugins.')
  await clock.advance(300)
  expect(w.reloads).toBe(1)
})

test('two toggles within 300 ms schedule exactly one reload', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  await $.command.run(mods('beta'))
  await clock.advance(100)
  await $.command.run(mods('alpha'))
  await clock.advance(299)
  expect(w.reloads).toBe(0)
  await clock.advance(1)
  expect(w.reloads).toBe(1)
  await clock.advance(1000)
  expect(w.reloads).toBe(1)
  expect(toggles(w).length).toBe(2)
})

// ---- a refused reload reaches the user ----

test('a refused reload shows a warning toast and the dialog message', async ($, on) => {
  const w = world({ refuseReload: 'session is stopping' })
  engine(on, w)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    if (!e.isRemoval) toasts.push(e.text)
    return { value: undefined }
  })
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'beta@market' })
  expect(toasts).toEqual(['beta enabled, reloading plugins.'])
  await clock.advance(300)
  expect(w.reloads).toBe(1)
  await clock.advance(0)
  expect(toasts[1]).toMatch(/^⚠ \/reload-plugins refused: /)
  expect(w.logs.some(l => l.startsWith('⚠ /reload-plugins refused: '))).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^⚠ \/reload-plugins refused/ }))?.text).toBeDefined()
  await ui.unmount()
})

// ---- the reload is asked for only after the post-toggle list read ----

test('a slow list read after a toggle holds the reload until the result is shown', async ($, on) => {
  const w = world({ slowListAfterToggle: true })
  engine(on, w)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    if (!e.isRemoval) toasts.push(e.text)
    return { value: undefined }
  })
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  const pressed = ui.press({ key: 'beta@market' })
  await clock.advance(1000) // the read is still running: no reload may have started
  expect(w.reloads).toBe(0)
  w.release()
  await pressed
  await clock.advance(0)
  expect(toasts).toEqual(['beta enabled, reloading plugins.'])
  await clock.advance(300)
  expect(w.reloads).toBe(1)
  await ui.unmount()
})

// ---- /mods set: a refused settings write is honoured ----

const OPTION_ROWS: ConfigRow[] = [
  {
    key: 'mod-switch.statusStyle',
    label: 'Status style',
    kind: 'choice',
    value: 'auto',
    options: ['dots', 'count', 'auto'],
    provider: { plugin: 'mod-switch', tier: 'user' },
    isLocked: false,
  },
]

const configures = (w: World) => w.calls.filter(c => c[1] === 'configure')

function options(on: On, set: (_: unknown, e: unknown) => unknown) {
  mock.clock(on)
  on('config.list', () => ({ value: OPTION_ROWS }))
  on('config.set', set as never)
}

test('/mods set: a denied settings write is reported and never retried through the CLI', async ($, on) => {
  const w = world()
  engine(on, w)
  options(on, () => ({ deny: 'locked by policy' }))
  await start($)
  const { text } = await $.command.run(mods('set statusStyle=count'))
  expect(text).toBe('⚠ statusStyle not changed: locked by policy')
  expect(configures(w)).toEqual([])
})

test('/mods set: a settings call that rejects falls back to the CLI, success', async ($, on) => {
  const w = world()
  engine(on, w)
  options(on, () => {
    throw new Error('no such row')
  })
  await start($)
  const { text } = await $.command.run(mods('set statusStyle=count'))
  expect(text).toBe('statusStyle set to count, reloading plugins.')
  expect(configures(w)).toEqual([['plugin', 'configure', 'mod-switch', '--values-stdin']])
})

test('/mods set: a settings call that rejects falls back to the CLI, failure shows the CLI text', async ($, on) => {
  const w = world({ fail: new Map([['configure', 'settings file is read-only']]) })
  engine(on, w)
  options(on, () => {
    throw new Error('no such row')
  })
  await start($)
  const { text } = await $.command.run(mods('set statusStyle=count'))
  expect(text).toBe('⚠ statusStyle not changed: settings file is read-only')
  expect(configures(w).length).toBe(1)
})

// The CLI fallback failing every way it can: the reply names the option once,
// carries one ⚠ and no "Error:", in each language.
const fallbackFailures: [string, Partial<World>][] = [
  ['times out', { hang: new Set(['configure']) }],
  ['is missing', { missing: true }],
  ['exits 1 with its own ⚠', { fail: new Map([['configure', '⚠ settings file is read-only']]) }],
]
for (const [lang, notChanged] of [['en_US.UTF-8', 'statusStyle not changed: '], ['de_DE.UTF-8', 'statusStyle nicht geändert: ']] as const) {
  for (const [how, over] of fallbackFailures) {
    test(`/mods set (${lang}): a CLI fallback that ${how} names the option once, one ⚠, no "Error:"`, async ($, on) => {
      const w = world({ ...over, lang })
      engine(on, w)
      options(on, () => {
        throw new Error('no such row')
      })
      await start($)
      const { text = '' } = await $.command.run(mods('set statusStyle=count'))
      expect(text.startsWith(`⚠ ${notChanged}`)).toBe(true)
      expect(text).not.toContain('statusStyle=count')
      expect(text.match(/⚠/g)?.length).toBe(1)
      expect(text).not.toContain('Error:')
      expect(text.length).toBeGreaterThan(`⚠ ${notChanged}`.length) // a reason follows
    })
  }
}

test('/mods set: a CLI fallback that fails without output gives the settings error', async ($, on) => {
  const w = world({ fail: new Map([['configure', '']]) })
  engine(on, w)
  options(on, () => {
    throw new Error('no such row')
  })
  await start($)
  const { text = '' } = await $.command.run(mods('set statusStyle=count'))
  // The settings call's own error stands in for the CLI's empty one.
  expect(text.startsWith('⚠ statusStyle not changed: ')).toBe(true)
  expect(text).toContain('config.set')
  expect(text.match(/⚠/g)?.length).toBe(1)
})

test('/mods set: a settings write that lands makes no CLI call', async ($, on) => {
  const w = world()
  engine(on, w)
  options(on, () => ({ value: 'count' }))
  await start($)
  const { text } = await $.command.run(mods('set statusStyle=count'))
  expect(text).toBe('statusStyle set to count, reloading plugins.')
  expect(configures(w)).toEqual([])
})

// ---- plugin list output is validated ----

const BAD_LISTS: [string, string][] = [
  ['no JSON', 'nothing to see here'],
  ['invalid JSON', '[{"id": "alpha@market", "enabled": tr'],
  ['not an array', '{"id": "alpha@market", "enabled": true}'],
  ['id not a string', '[{"id": 7, "enabled": true}]'],
  ['enabled not a boolean', '[{"id": "alpha@market", "enabled": "yes"}]'],
  ['an item not an object', '[null]'],
]

for (const [what, out] of BAD_LISTS) {
  test(`/mods <name>: plugin list with ${what} gives one clear error and toggles nothing`, async ($, on) => {
    const w = world({ listOut: out })
    engine(on, w)
    const clock = mock.clock(on)
    await start($)
    await clock.advance(0)
    const { text } = await $.command.run(mods('beta'))
    expect(text).toBe('⚠ Unexpected output from claude plugin list')
    expect(toggles(w).length).toBe(0)
  })
}

test('/mods <name>: the malformed-list error is localized (de)', async ($, on) => {
  const w = world({ listOut: 'kaputt', lang: 'de_DE.UTF-8' })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const { text } = await $.command.run(mods('beta'))
  expect(text).toBe('⚠ Unerwartete Ausgabe von claude plugin list')
})

test('dialog: a malformed list shows the error and keeps the stored list', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0) // the good list is stored at session start
  w.listOut = '[{"id": 1}]'
  await $.command.run(mods(''))
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: '⚠ Unexpected output from claude plugin list' }))?.text).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'alpha@market' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'no-such@market' })).toBeUndefined()
  await ui.unmount()
})

test('a plugin list with text and a stray "[" before the JSON still parses', async ($, on) => {
  const w = world()
  w.listOut = `Model? [1] Sonnet  [2] Opus (default)\n${reported(w.plugins)}`
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const { text } = await $.command.run(mods('beta'))
  expect(text).toBe('beta enabled, reloading plugins.')
  expect(toggles(w)).toEqual([['plugin', 'enable', 'beta@market', '--json']])
})

// ---- plugin configure --json goes through the same parse ----

const GOOD_CONFIGURE = JSON.stringify({ inputs: { statusStyle: 'auto' }, choices: { statusStyle: ['dots', 'count', 'auto'] } })

const BAD_CONFIGURES: [string, string][] = [
  ['no JSON', 'nothing to see here'],
  ['invalid JSON', '{"choices": {"statusStyle": ['],
  ['an array', '[1, 2]'],
  ['choices not lists of strings', '{"choices": {"statusStyle": "auto"}}'],
  ['inputs not an object', '{"inputs": 3, "choices": {}}'],
]

for (const [what, out] of BAD_CONFIGURES) {
  test(`/mods set: plugin configure with ${what} gives the clear error and writes nothing`, async ($, on) => {
    const w = world({ configureOut: out })
    engine(on, w)
    mock.clock(on)
    await start($)
    const { text } = await $.command.run(mods('set statusStyle=count'))
    expect(text).toBe("⚠ mod-switch's options could not be read: Unexpected output from claude plugin configure")
    expect(w.calls.some(c => c.includes('--values-stdin'))).toBe(false)
  })
}

test('/mods set: plugin configure output with text before the JSON lists the options', async ($, on) => {
  const w = world({ configureOut: `Model? [1] Sonnet {2} Opus\n${GOOD_CONFIGURE}` })
  engine(on, w)
  mock.clock(on)
  await start($)
  const { text } = await $.command.run(mods('set'))
  expect(text).toContain('statusStyle')
  expect(text).toContain('(dots | count | auto)')
})

// ---- control characters are shown stripped, sent raw ----

const EVIL = '\x1b[31mev\u0085il\x07@mar\x1b[0mket'

test('an id with control characters is drawn and reported without them, and toggled by its raw id', async ($, on) => {
  const w = world()
  w.plugins.push({ id: EVIL, enabled: false })
  engine(on, w)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    if (!e.isRemoval) toasts.push(e.text)
    return { value: undefined }
  })
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: '  @market' }))?.text).toBeDefined()
  await ui.press({ key: EVIL })
  expect(toasts).toEqual(['evil enabled, reloading plugins.'])
  expect(toggles(w)).toEqual([['plugin', 'enable', EVIL, '--json']])
  await ui.unmount()
})

test('a refused toggle of such an id reports a clean name', async ($, on) => {
  const w = world({ fail: new Map([['enable', 'nope']]) })
  w.plugins.push({ id: EVIL, enabled: false })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: EVIL })
  expect((await ui.find({ type: 'Text', text: '⚠ Refused (enable evil): nope' }))?.text).toBeDefined()
  expect(toggles(w)).toEqual([['plugin', 'enable', EVIL, '--json']])
  await ui.unmount()
})

// ---- claude from the running installation first ----

const OWN = '/home/t/.local/share/claude/versions/2.1.346'

async function binsUsedForToggle($: Engine, on: On, w: World) {
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  await $.command.run(mods('beta'))
  return w.bins.filter((_, i) => w.calls[i]?.[0] === 'plugin')
}

test('the running executable runs every CLI call when it reports the session version', async ($, on) => {
  const w = world({ execPath: OWN, sessionVersion: '2.1.346' })
  w.versions.set(OWN, '2.1.346 (Claude Code)')
  const used = await binsUsedForToggle($, on, w)
  expect(used.length).toBeGreaterThan(0)
  expect(new Set(used)).toEqual(new Set([OWN]))
  expect(w.bins).not.toContain('claude')
  expect(w.logs).toContain(`mod-switch: claude CLI ${OWN}`)
})

test('an executable path of another version is passed over for PATH', async ($, on) => {
  const w = world({ execPath: OWN, sessionVersion: '2.1.346' })
  w.versions.set(OWN, '2.1.34 (Claude Code)')
  const used = await binsUsedForToggle($, on, w)
  expect(new Set(used)).toEqual(new Set(['claude']))
})

test('without CLAUDE_CODE_EXECPATH, PATH is used as before', async ($, on) => {
  const w = world({ sessionVersion: '2.1.346' })
  const used = await binsUsedForToggle($, on, w)
  expect(new Set(used)).toEqual(new Set(['claude']))
})

test('when the session version is unknown, the executable path is not trusted', async ($, on) => {
  const w = world({ execPath: OWN })
  w.versions.set(OWN, '2.1.346 (Claude Code)')
  const used = await binsUsedForToggle($, on, w)
  expect(new Set(used)).toEqual(new Set(['claude']))
})

// ---- /mods set: a denial without a reason is still a denial ----

test('/mods set: a denial with an empty reason is reported as not changed, no CLI call', async ($, on) => {
  const w = world()
  engine(on, w)
  options(on, () => ({ deny: '' }))
  await start($)
  const { text } = await $.command.run(mods('set statusStyle=count'))
  expect(text).toBe('⚠ statusStyle not changed: ')
  expect(configures(w)).toEqual([])
})

// ==== /mods matching, /mods set parsing and option values ====

// ---- /mods <name> is case-insensitive, lists candidates on ambiguity ----

for (const typed of ['BETA', 'Beta@Market']) {
  test(`/mods ${typed} finds beta@market, case ignored`, async ($, on) => {
    const w = world()
    engine(on, w)
    const clock = mock.clock(on)
    await start($)
    await clock.advance(0)
    const { text } = await $.command.run(mods(typed))
    expect(toggles(w)).toEqual([['plugin', 'enable', 'beta@market', '--json']])
    expect(text).toContain('beta enabled')
  })
}

test('/mods Plugin-Authoring finds the built-in form, case ignored', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  await $.command.run(mods('Plugin-Authoring --yes'))
  expect(toggles(w)).toEqual([['plugin', 'disable', 'cc-plugin-plugin-authoring@builtin', '--json']])
})

const twoBetas = () =>
  world({
    plugins: [
      { id: 'beta@market', enabled: false },
      { id: 'beta@other', enabled: false },
      { id: 'mod-switch@market', enabled: true },
    ],
  })

test('/mods <name> matching plugins in two marketplaces lists them and toggles nothing', async ($, on) => {
  const w = twoBetas()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const { text } = await $.command.run(mods('beta'))
  expect(text).toBe('⚠ “beta” matches several mods: beta@market, beta@other. Use the full id.')
  expect(toggles(w).length).toBe(0)
})

test('/mods <name>: the ambiguity message is localized (de)', async ($, on) => {
  const w = { ...twoBetas(), lang: 'de_DE.UTF-8' }
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const { text } = await $.command.run(mods('BETA'))
  expect(text).toBe('⚠ „BETA“ passt auf mehrere Mods: beta@market, beta@other. Bitte die volle ID angeben.')
  expect(toggles(w).length).toBe(0)
})

test('/mods <full id> picks exactly one of the same-named plugins', async ($, on) => {
  const w = twoBetas()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  await $.command.run(mods('beta@other'))
  expect(toggles(w)).toEqual([['plugin', 'enable', 'beta@other', '--json']])
})

// ---- /mods <name> rejects extra words ----

test('/mods <name> with a second word is rejected, no CLI call', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const before = w.calls.length
  const { text } = await $.command.run(mods('beta alpha --yes'))
  expect(text).toBe('⚠ /mods takes one mod name, not “beta alpha”.')
  expect(w.calls.length).toBe(before)
})

test('/mods <name>: the extra-words message is localized (de)', async ($, on) => {
  const w = world({ lang: 'de_DE.UTF-8' })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const { text } = await $.command.run(mods('beta alpha'))
  expect(text).toBe('⚠ /mods nimmt einen Mod-Namen, nicht „beta alpha“.')
  expect(toggles(w).length).toBe(0)
})

test('/mods <name> --yes with a single name still toggles', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  await $.command.run(mods('--yes beta'))
  expect(toggles(w)).toEqual([['plugin', 'enable', 'beta@market', '--json']])
})

test('/mods beta --ja toggles beta: --ja is ignored like any unknown flag', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  await $.command.run(mods('beta --ja'))
  expect(toggles(w)).toEqual([['plugin', 'enable', 'beta@market', '--json']])
})

test('/mods plugin-authoring --ja confirms nothing: only --yes does', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const { text } = await $.command.run(mods('plugin-authoring --ja'))
  expect(text).toBe(
    '⚠ plugin-authoring not disabled: this removes the tools for building mods. Confirm with /mods plugin-authoring --yes',
  )
  expect(toggles(w)).toEqual([])
  await $.command.run(mods('plugin-authoring --yes'))
  expect(toggles(w)).toEqual([['plugin', 'disable', 'cc-plugin-plugin-authoring@builtin', '--json']])
})

// ---- /mods set splits at the first "=", rejects extra words ----

test('/mods set key=a=b keeps "a=b" as the value', async ($, on) => {
  const w = world()
  engine(on, w)
  const sets: unknown[] = []
  options(on, (_: unknown, e: unknown) => (sets.push(e), { value: 'count' }))
  await start($)
  const { text } = await $.command.run(mods('set statusStyle=a=b'))
  expect(text).toBe('⚠ “a=b” is not a value of statusStyle. Allowed: dots | count | auto')
  expect(sets).toEqual([])
})

for (const args of ['set statusStyle=count x', 'set statusStyle count x', 'style count x']) {
  test(`/mods ${args}: the extra word is rejected and nothing is written`, async ($, on) => {
    const w = world()
    engine(on, w)
    const sets: unknown[] = []
    options(on, (_: unknown, e: unknown) => (sets.push(e), { value: 'count' }))
    await start($)
    const { text } = await $.command.run(mods(args))
    expect(text).toBe('⚠ Too many words for /mods set: “x”. Use /mods set <option>=<value>')
    expect(sets).toEqual([])
    expect(configures(w)).toEqual([])
  })
}

test('/mods set: the extra-words message is localized (de)', async ($, on) => {
  const w = world({ lang: 'de_DE.UTF-8' })
  engine(on, w)
  options(on, () => ({ value: 'count' }))
  await start($)
  const { text } = await $.command.run(mods('set statusStyle = count x'))
  expect(text).toBe('⚠ Zu viele Wörter für /mods set: „x“. Richtig: /mods set <Option>=<Wert>')
})

test('/mods set key = value with spaces around "=" still sets', async ($, on) => {
  const w = world()
  engine(on, w)
  const sets: unknown[] = []
  options(on, (_: unknown, e: unknown) => (sets.push(e), { value: 'count' }))
  await start($)
  const { text } = await $.command.run(mods('set statusStyle = count'))
  expect(text).toBe('statusStyle set to count, reloading plugins.')
  expect(sets.length).toBe(1)
})

test('/mods set key value without "=" sets', async ($, on) => {
  const w = world()
  engine(on, w)
  const sets: unknown[] = []
  options(on, (_: unknown, e: unknown) => (sets.push(e), { value: 'count' }))
  await start($)
  const { text } = await $.command.run(mods('set statusStyle count'))
  expect(text).toBe('statusStyle set to count, reloading plugins.')
  expect(sets.length).toBe(1)
})

// ---- /mods set: a failed option read has its own message ----

test('/mods set: a failing plugin configure reads as an unreadable list, not "not changed"', async ($, on) => {
  const w = world({ fail: new Map([['configure', 'marketplace cache corrupt']]) })
  engine(on, w)
  mock.clock(on)
  await start($)
  const { text } = await $.command.run(mods('set statusStyle=count'))
  expect(text).toBe("⚠ mod-switch's options could not be read: marketplace cache corrupt")
  expect(w.calls.some(c => c.includes('--values-stdin'))).toBe(false)
})

test('/mods set with claude missing reads as an unreadable list (de)', async ($, on) => {
  const w = world({ missing: true, lang: 'de_DE.UTF-8' })
  engine(on, w)
  mock.clock(on)
  await start($)
  const { text } = await $.command.run(mods('set'))
  expect(text).toBe('⚠ Optionen von mod-switch nicht lesbar: claude-CLI nicht gefunden (gesucht im PATH und in ~/.local/bin)')
})

// ---- unset options are shown at their declared default ----

const unsetRows = (value: unknown) => OPTION_ROWS.map(r => ({ ...r, value }))

for (const [what, value] of [['undefined', undefined], ['blank', '']] as const) {
  test(`/mods set lists a ${what} settings value as the declared default`, async ($, on) => {
    const w = world()
    engine(on, w)
    mock.clock(on)
    on('config.list', () => ({ value: unsetRows(value) as never }))
    await start($)
    const { text } = await $.command.run(mods('set'))
    expect(text).toContain('  statusStyle  auto    (dots | count | auto)')
    expect(text).not.toContain('undefined')
  })
}

test('/mods set via the CLI lists an option missing from inputs as the declared default', async ($, on) => {
  const w = world({ configureOut: JSON.stringify({ inputs: {}, choices: { statusStyle: ['dots', 'count', 'auto'] } }) })
  engine(on, w)
  mock.clock(on)
  await start($)
  const { text } = await $.command.run(mods('set'))
  expect(text).toContain('  statusStyle  auto    (dots | count | auto)')
})

test('the shown value is the one in effect from the options mod-switch was loaded with', { options: { statusStyle: 'dots' } }, async ($, on) => {
  const w = world({ configureOut: JSON.stringify({ choices: { statusStyle: ['dots', 'count', 'auto'] } }) })
  engine(on, w)
  mock.clock(on)
  await start($)
  const { text } = await $.command.run(mods('set'))
  expect(text).toContain('  statusStyle  dots    (dots | count | auto)')
})

test('/mods set to the declared default while unset says it already is', async ($, on) => {
  const w = world()
  engine(on, w)
  mock.clock(on)
  const sets: unknown[] = []
  on('config.list', () => ({ value: unsetRows(undefined) as never }))
  on('config.set', ((_: unknown, e: unknown) => (sets.push(e), { value: 'auto' })) as never)
  await start($)
  const { text } = await $.command.run(mods('set statusStyle=auto'))
  expect(text).toBe('statusStyle is already auto.')
  expect(sets).toEqual([])
})

// ---- /mods matching and /mods set: edge cases ----

test('/mods <name> matching both a marketplace plugin and the built-in form lists both', async ($, on) => {
  const w = world({
    plugins: [
      { id: 'plugin-authoring@market', enabled: false },
      { id: 'cc-plugin-plugin-authoring@builtin', enabled: true },
      { id: 'mod-switch@market', enabled: true },
    ],
  })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const { text } = await $.command.run(mods('plugin-authoring --yes'))
  expect(text).toBe(
    '⚠ “plugin-authoring” matches several mods: plugin-authoring@market, cc-plugin-plugin-authoring@builtin. Use the full id.',
  )
  expect(toggles(w).length).toBe(0)
})

test('/mods set key= with nothing after "=" still asks for a value', async ($, on) => {
  const w = world()
  engine(on, w)
  options(on, () => ({ value: 'count' }))
  await start($)
  const { text } = await $.command.run(mods('set statusStyle='))
  expect(text).toBe('⚠ statusStyle needs a value: /mods set statusStyle=<dots | count | auto>')
})

test('a valid stored value is shown over the one mod-switch was loaded with', { options: { statusStyle: 'dots' } }, async ($, on) => {
  const w = world()
  engine(on, w)
  mock.clock(on)
  on('config.list', () => ({ value: OPTION_ROWS.map(r => ({ ...r, value: 'count' })) as never }))
  await start($)
  const { text } = await $.command.run(mods('set'))
  expect(text).toContain('  statusStyle  count   (dots | count | auto)')
})

// ---- prototype keys are not languages ----

const PROTO_KEYS = ['toString', 'constructor', '__proto__', 'hasOwnProperty']

test('an option naming a prototype key is no language: the locale decides', async () => {
  for (const key of PROTO_KEYS) {
    expect(pickLang(key, ['de_DE.UTF-8'])).toBe('de')
    expect(pickLang(key, [])).toBe('en')
  }
})

test('a locale whose code is a prototype key is no language', async () => {
  // A guard, not a proof: fromLocale takes two letters, and no two-letter key is inherited.
  for (const key of PROTO_KEYS) expect(pickLang('auto', [key])).toBe('en')
  expect(pickLang('auto', ['__proto__.UTF-8'])).toBe('en')
})

// No end-to-end case: the engine reads an option value outside plugin.json's
// options as the default ("auto") before register sees it, so only pickLang's
// own contract can be tested.

// ---- LANGUAGE first, a colon list in order ----

const ONE_NAME_DE = '⚠ /mods nimmt einen Mod-Namen, nicht „a b“.'
const ONE_NAME_EN = '⚠ /mods takes one mod name, not “a b”.'

test('LANGUAGE comes before LC_ALL, LC_MESSAGES and LANG', async () => {
  expect(pickLang('auto', ['de', 'en_US.UTF-8', 'en_US.UTF-8', 'en_US.UTF-8'])).toBe('de')
  expect(pickLang('auto', ['en', 'de_DE.UTF-8', undefined, 'de_DE.UTF-8'])).toBe('en')
})

test('a LANGUAGE list is tried in order, its first supported entry wins', async () => {
  expect(pickLang('auto', ['fr:de:en', undefined, undefined, 'en_US.UTF-8'])).toBe('de')
  expect(pickLang('auto', ['en_GB:de', undefined, undefined, undefined])).toBe('en')
  expect(pickLang('auto', [':de', undefined, undefined, undefined])).toBe('de') // an empty entry is skipped
})

test('an unset or empty LANGUAGE leaves the choice to LC_ALL, LC_MESSAGES and LANG', async () => {
  expect(pickLang('auto', [undefined, 'de_DE.UTF-8', undefined, 'en_US.UTF-8'])).toBe('de')
  expect(pickLang('auto', ['', undefined, undefined, 'de_DE.UTF-8'])).toBe('de')
  expect(pickLang('auto', ['C', undefined, undefined, 'de_DE.UTF-8'])).toBe('de')
})

test('an explicit option still beats LANGUAGE', async () => {
  expect(pickLang('en', ['de', undefined, undefined, 'de_DE.UTF-8'])).toBe('en')
})

test('a session with LANGUAGE=fr:de and LANG=en_US speaks German', async ($, on) => {
  engine(on, world({ language: 'fr:de', lang: 'en_US.UTF-8' }))
  await start($)
  const { text } = await $.command.run(mods('a b'))
  expect(text).toBe(ONE_NAME_DE)
})

test('a session without LANGUAGE follows LANG as before', async ($, on) => {
  engine(on, world({ lang: 'en_US.UTF-8' }))
  await start($)
  const { text } = await $.command.run(mods('a b'))
  expect(text).toBe(ONE_NAME_EN)
})

// ---- an unsupported locale falls through ----

test('a set but unsupported variable leaves the choice to the next one', async () => {
  expect(pickLang('auto', [undefined, 'fr_FR.UTF-8', undefined, 'de_DE.UTF-8'])).toBe('de')
  expect(pickLang('auto', ['fr:it', undefined, 'ja_JP.UTF-8', 'de_DE.UTF-8'])).toBe('de')
  expect(pickLang('auto', ['fr', 'en_US.UTF-8', undefined, 'de_DE.UTF-8'])).toBe('en')
})

test('with no supported locale anywhere the language is English', async () => {
  expect(pickLang('auto', ['fr:it', 'fr_FR.UTF-8', 'ja_JP.UTF-8', 'es_ES.UTF-8'])).toBe('en')
  expect(pickLang('auto', [undefined, undefined, undefined, undefined])).toBe('en')
})

test('C and POSIX still count as unset between unsupported locales', async () => {
  expect(pickLang('auto', ['C', 'POSIX', 'C.UTF-8', 'de_DE.UTF-8'])).toBe('de')
  expect(pickLang('auto', ['fr', 'C', undefined, 'de_DE.UTF-8'])).toBe('de')
})

test('a session with LC_ALL=fr_FR and LANG=de_DE speaks German', async ($, on) => {
  engine(on, world({ lcAll: 'fr_FR.UTF-8', lang: 'de_DE.UTF-8' }))
  await start($)
  const { text } = await $.command.run(mods('a b'))
  expect(text).toBe(ONE_NAME_DE)
})

// ---- language choice: edges and unchanged behaviour ----

test('locale entries match case-insensitively and with any region or separator', async () => {
  expect(pickLang('auto', ['DE', undefined, undefined, 'en_US.UTF-8'])).toBe('de')
  expect(pickLang('auto', ['de-AT', undefined, undefined, 'en_US.UTF-8'])).toBe('de')
  expect(pickLang('auto', ['de:', undefined, undefined, 'en_US.UTF-8'])).toBe('de') // a trailing colon
  expect(pickLang('auto', ['C.UTF-8:de', undefined, undefined, 'en_US.UTF-8'])).toBe('de')
})

test('LC_MESSAGES decides when LANGUAGE and LC_ALL are unset', async ($, on) => {
  engine(on, world({ lcMessages: 'de_DE.UTF-8', lang: 'en_US.UTF-8' }))
  await start($)
  const { text } = await $.command.run(mods('a b'))
  expect(text).toBe(ONE_NAME_DE)
})

test('language=en beats a German LANGUAGE in a session', { options: { language: 'en' } }, async ($, on) => {
  engine(on, world({ language: 'de', lang: 'de_DE.UTF-8' }))
  await start($)
  const { text } = await $.command.run(mods('a b'))
  expect(text).toBe(ONE_NAME_EN)
})

test('language=de beats an English LANGUAGE in a session', { options: { language: 'de' } }, async ($, on) => {
  engine(on, world({ language: 'en', lang: 'en_US.UTF-8' }))
  await start($)
  const { text } = await $.command.run(mods('a b'))
  expect(text).toBe(ONE_NAME_DE)
})

test('a session with LANG=C and nothing else speaks English', async ($, on) => {
  engine(on, world({ lang: 'C' }))
  await start($)
  const { text } = await $.command.run(mods('a b'))
  expect(text).toBe(ONE_NAME_EN)
})

// ---- an empty list is not "Loading" ----

const ONLY_SELF = [{ id: 'mod-switch@market', enabled: true }]

test('dialog: an empty list shows "no plugins" once loaded, never "Loading"', async ($, on) => {
  engine(on, world({ plugins: ONLY_SELF }))
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  await $.command.run(mods(''))
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'No other mods installed.' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Loading list …' })).toBeUndefined()
  await ui.unmount()
})

test('dialog: "Loading" shows only until the first list read answers', async ($, on) => {
  const w = world({ plugins: ONLY_SELF, slow: new Set(['list']) })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'Loading list …' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'No other mods installed.' })).toBeUndefined()
  await ui.unmount()
  w.release()
  await clock.advance(0)
  const ui2 = await $.ui.mount(PANE)
  expect(await ui2.find({ type: 'Text', text: 'No other mods installed.' })).toBeDefined()
  expect(await ui2.find({ type: 'Text', text: 'Loading list …' })).toBeUndefined()
  await ui2.unmount()
})

test('dialog: the "no plugins" text is localized (de)', async ($, on) => {
  engine(on, world({ plugins: ONLY_SELF, lang: 'de_DE.UTF-8' }))
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'Keine weiteren Mods installiert.' })).toBeDefined()
  await ui.unmount()
})

// ---- status line helper: the text mod-switch hands to the engine ----

const STATUS_PROPS = { isManaged: false, isWorking: false, maxRows: 5, columns: 80 }

/**
 * Captures what mod-switch hands the engine for the status line (a test hook is
 * the bottom). Call before the test's first $ call; `draw` mounts over `text`.
 */
function statusLine(on: On) {
  let seen: string | null | undefined
  on('ui.render', { component: 'StatusLine' }, (_, e) => {
    seen = e.props.text
    return { type: 'engine', ref: 1 } as never
  })
  return async ($: Engine, text: string | null) => {
    seen = undefined
    const ui = await $.ui.mount({ plugin: 'mod-switch', component: 'StatusLine', surface: 'terminal', props: { text, ...STATUS_PROPS } } as never)
    await ui.unmount()
    return seen
  }
}

const strip = (s: string | null | undefined) => (s ?? '').replace(/\x1b\[[0-9;]*m/g, '')

// ---- status-line dots are readable without colour ----
// A base line with its own escape sequences (any base line takes the ANSI path).
const BOLD_BASE = '\x1b[1mbase\x1b[0m'

test('dots mode: an enabled plugin is ●, a disabled one ○, also without colour', { options: { statusStyle: 'dots' } }, async ($, on) => {
  engine(on, world()) // alpha on, beta off
  const draw = statusLine(on)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const text = await draw($, BOLD_BASE)
  expect(strip(text)).toBe('base · Mods ●○')
  expect(text).toBe(`${BOLD_BASE} · Mods \x1b[32m●\x1b[0m\x1b[31m○\x1b[0m`) // colours unchanged
})

test('auto mode up to 8 plugins uses the same glyphs', async ($, on) => {
  engine(on, world({ plugins: [{ id: 'a@m', enabled: false }, { id: 'b@m', enabled: true }, { id: 'c@m', enabled: false }] }))
  const draw = statusLine(on)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  expect(strip(await draw($, BOLD_BASE))).toBe('base · Mods ○●○')
})

test('count mode is unchanged', { options: { statusStyle: 'count' } }, async ($, on) => {
  engine(on, world())
  const draw = statusLine(on)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  expect(await draw($, BOLD_BASE)).toBe(`${BOLD_BASE} · Mods \x1b[33m1/2\x1b[0m`)
})

const installed = (count: number, isOn: (i: number) => boolean) =>
  Array.from({ length: count }, (_, i) => ({ id: `p${i}@m`, enabled: isOn(i) }))

test('auto mode: 8 plugins are dots, 9 a count; built-ins and mod-switch are not counted', async ($, on) => {
  const builtinAndSelf = [
    { id: 'mod-switch@market', enabled: true },
    { id: 'cc-plugin-plugin-authoring@builtin', enabled: true },
  ]
  const w = world({ plugins: [...installed(8, () => true), ...builtinAndSelf] })
  engine(on, w)
  const draw = statusLine(on)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  expect(strip(await draw($, 'base'))).toBe('base · Mods ●●●●●●●●')
  w.plugins.push({ id: 'p8@m', enabled: false })
  await $.command.run(mods('p0')) // a toggle re-reads the list
  await clock.advance(1000)
  expect(strip(await draw($, 'base'))).toBe('base · Mods 7/9')
})

test('count mode: all on is green, none on is red', { options: { statusStyle: 'count' } }, async ($, on) => {
  const w = world({ plugins: installed(3, () => true) })
  engine(on, w)
  const draw = statusLine(on)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  expect(await draw($, 'base')).toBe('base · Mods \x1b[32m3/3\x1b[0m')
  for (const p of w.plugins) p.enabled = false
  await $.command.run(mods('p0')) // p0 back on: 1/3
  await clock.advance(1000)
  expect(await draw($, 'base')).toBe('base · Mods \x1b[33m1/3\x1b[0m')
  await $.command.run(mods('p0')) // off again: 0/3
  await clock.advance(1000)
  expect(await draw($, 'base')).toBe('base · Mods \x1b[31m0/3\x1b[0m')
})


test('a plain status line gets the same ANSI glyphs', async ($, on) => {
  engine(on, world())
  const draw = statusLine(on)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  expect(await draw($, 'base')).toBe('base · Mods \x1b[32m●\x1b[0m\x1b[31m○\x1b[0m')
})

// ---- outside changes reach the status line ----

const listReads = (w: World) => w.calls.filter(c => c[1] === 'list').length

test('a plugin switched outside mod-switch shows in the status line 500 ms after the settings change', async ($, on) => {
  const w = world() // alpha on, beta off
  engine(on, w)
  const draw = statusLine(on)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  expect(await draw($, 'base')).toBe('base · Mods \x1b[32m●\x1b[0m\x1b[31m○\x1b[0m')
  w.plugins = w.plugins.map(p => (p.id === 'beta@market' ? { ...p, enabled: true } : p)) // a shell `claude plugin enable beta`
  await $.classic.ConfigChange({ source: 'user_settings' })
  await clock.advance(499)
  expect(await draw($, 'base')).toBe('base · Mods \x1b[32m●\x1b[0m\x1b[31m○\x1b[0m') // not yet
  await clock.advance(1)
  expect(await draw($, 'base')).toBe('base · Mods \x1b[32m●\x1b[0m\x1b[32m●\x1b[0m')
})

test('a burst of settings changes reads the list once', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const before = listReads(w)
  for (const source of ['user_settings', 'project_settings', 'local_settings'] as const) {
    await $.classic.ConfigChange({ source })
    await clock.advance(100)
  }
  await clock.advance(500)
  expect(listReads(w) - before).toBe(1)
})

test('without a settings change no extra list read happens', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const before = listReads(w)
  await clock.advance(60_000)
  expect(listReads(w)).toBe(before)
})

// ---- background refresh: never during a toggle, silent on failure ----

const ON_OFF = 'base · Mods \x1b[32m●\x1b[0m\x1b[31m○\x1b[0m'
const ON_ON = 'base · Mods \x1b[32m●\x1b[0m\x1b[32m●\x1b[0m'

test('a settings change during a toggle starts no background list read', async ($, on) => {
  const w = world({ slow: new Set(['enable']) })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const toggling = $.command.run(mods('beta'))
  await clock.advance(0) // the toggle holds busy, waiting on enable
  const before = listReads(w)
  await $.classic.ConfigChange({ source: 'user_settings' })
  await clock.advance(500)
  expect(listReads(w)).toBe(before)
  w.release()
  expect((await toggling).text).toBe('beta enabled, reloading plugins.')
})

test('a background read that a newer list overtook is dropped', async ($, on) => {
  const w = world() // alpha on, beta off
  engine(on, w)
  const draw = statusLine(on)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  w.snapshotNextList = true // the background read sees beta off, and answers late
  await $.classic.ConfigChange({ source: 'user_settings' })
  await clock.advance(500)
  w.plugins = w.plugins.map(p => (p.id === 'beta@market' ? { ...p, enabled: true } : p))
  await $.command.run(mods('')) // the dialog reads and stores beta on
  await clock.advance(0)
  expect(await draw($, 'base')).toBe(ON_ON)
  w.release()
  await clock.advance(0)
  expect(await draw($, 'base')).toBe(ON_ON) // the old answer did not overwrite it
})

test('a failed background read shows nothing, keeps the list and logs to debug', async ($, on) => {
  const w = world()
  engine(on, w)
  const draw = statusLine(on)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    if (!e.isRemoval) toasts.push(e.text)
    return { value: undefined }
  })
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  w.fail.set('list', 'boom')
  await $.classic.ConfigChange({ source: 'user_settings' })
  await clock.advance(500)
  expect(toasts).toEqual([])
  expect(w.logs).toContain('mod-switch: background refresh: boom')
  expect(await draw($, 'base')).toBe(ON_OFF)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /boom/ })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'beta@market' })).toBeDefined()
  await ui.unmount()
})

// ---- the status line still passes the line on to other plugins ----

async function keepsBeneath($: Engine, text: string | null) {
  const ui = await $.ui.mount({ plugin: 'mod-switch', component: 'StatusLine', surface: 'terminal', props: { text, ...STATUS_PROPS } } as never)
  const kept = await ui.keepsBeneath()
  await ui.unmount()
  return kept
}

test('status line relay: kept with plugins, a plain or coloured line, or none', async ($, on) => {
  engine(on, world())
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  for (const text of [null, 'base', BOLD_BASE, 'a\nb']) expect(await keepsBeneath($, text)).toBe(true)
})

test('status line relay: kept with no other plugins (013) and before the first load', async ($, on) => {
  const w = world({ plugins: ONLY_SELF, slow: new Set(['list']) })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  expect(await keepsBeneath($, 'base')).toBe(true) // not loaded yet
  w.release()
  await clock.advance(0)
  expect(await keepsBeneath($, 'base')).toBe(true) // loaded, empty
})

test('status line relay: kept after an outside change and a background read (007)', async ($, on) => {
  const w = world()
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  w.plugins = w.plugins.map(p => (p.id === 'beta@market' ? { ...p, enabled: true } : p))
  await $.classic.ConfigChange({ source: 'user_settings' })
  await clock.advance(500)
  expect(await keepsBeneath($, 'base')).toBe(true)
  w.fail.set('list', 'boom')
  await $.classic.ConfigChange({ source: 'user_settings' })
  await clock.advance(500)
  expect(await keepsBeneath($, 'base')).toBe(true) // after a failed background read too
})

test('dialog: after a failed first read the warning shows, not "Loading" or "no plugins"', async ($, on) => {
  const w = world({ fail: new Map([['list', 'boom']]) })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  await $.command.run(mods(''))
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /boom/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Loading list …' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'No other mods installed.' })).toBeUndefined()
  await ui.unmount()
})

// ---- only mods are listed: hooks/hooks.json with a non-empty modules array ----

/** The ids the dialog shows a row for, in order, after a session start. */
async function listed($: Engine, on: On, w: World): Promise<string[]> {
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount(PANE)
  const rows = await ui.findAll({ type: 'Button' })
  await ui.unmount()
  return rows.map(row => String(row.key))
}

const one = (plugin: Partial<FakePlugin> = {}) => [{ id: 'x@m', enabled: true, ...plugin }]

test('a plugin with a hooks module is listed, enabled or disabled', async ($, on) => {
  const w = world({ plugins: [...one(), { id: 'y@m', enabled: false }] })
  expect(await listed($, on, w)).toEqual(['x@m', 'y@m'])
})

for (const [what, text] of [
  ['no hooks.json', null],
  ['a hooks.json without modules', '{"hooks": {}}'],
  ['an empty modules array', '{"modules": []}'],
  ['modules that is no array', '{"modules": "./register.tsx"}'],
  ['a hooks.json that is no JSON', '{"modules": ['],
  ['a hooks.json that is no object', 'null'],
] as const) {
  test(`a plugin with ${what} is not listed`, async ($, on) => {
    const w = world({ plugins: [...one(), { id: 'y@m', enabled: true }], hooksJson: new Map([['/p/x@m', text]]) })
    expect(await listed($, on, w)).toEqual(['y@m'])
  })
}

test('a plugin whose folder cannot be read is still listed', async ($, on) => {
  const w = world({ plugins: one(), unreadable: new Set(['/p/x@m']) })
  expect(await listed($, on, w)).toEqual(['x@m'])
})

test('a plugin whose hooks.json is there but cannot be read is still listed', async ($, on) => {
  const w = world({ plugins: one(), unreadable: new Set(['/p/x@m/hooks/hooks.json']) })
  expect(await listed($, on, w)).toEqual(['x@m'])
})

test('without any path a built-in is listed, another plugin is not', async ($, on) => {
  const w = world({ plugins: [...one({ installPath: null }), { id: 'cc-plugin-y@builtin', enabled: true }] })
  expect(await listed($, on, w)).toEqual(['cc-plugin-y@builtin'])
})

test('readFromFolder decides over installPath', async ($, on) => {
  const w = world({
    plugins: [
      { id: 'x@m', enabled: true, readFromFolder: '/dev/x' },
      { id: 'y@m', enabled: true, readFromFolder: '/dev/y' },
    ],
    hooksJson: new Map([
      ['/p/x@m', null], // a mod only in its folder
      ['/dev/y', null], // a mod only in its installed copy
    ]),
  })
  expect(await listed($, on, w)).toEqual(['x@m'])
})

test('/mods <name> finds no plugin that is not a mod, and toggles nothing', async ($, on) => {
  const w = world({ hooksJson: new Map([['/p/beta@market', null]]) })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const { text } = await $.command.run(mods('beta'))
  expect(text).toBe('No installed mod “beta”.')
  expect(toggles(w).length).toBe(0)
})

test('/mods <name>: the not-found message is localized (de)', async ($, on) => {
  const w = world({ hooksJson: new Map([['/p/beta@market', null]]), lang: 'de_DE.UTF-8' })
  engine(on, w)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  const { text } = await $.command.run(mods('beta'))
  expect(text).toBe('Kein Mod „beta“ installiert.')
  expect(toggles(w).length).toBe(0)
})

test('the status line counts only mods', { options: { statusStyle: 'count' } }, async ($, on) => {
  const w = world({ plugins: installed(4, i => i === 0), hooksJson: new Map([['/p/p3@m', null]]) })
  engine(on, w)
  const draw = statusLine(on)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  expect(strip(await draw($, 'base'))).toBe('base · Mods 1/3')
})

// ---- mods are grouped by marketplace and sorted by name ----

const UNSORTED = [
  { id: 'cc-plugin-z@builtin', enabled: true },
  { id: 'zeta@alpha-market', enabled: true },
  { id: 'beta@zoo', enabled: false },
  { id: 'cc-plugin-a@builtin', enabled: true },
  { id: 'Delta@alpha-market', enabled: false },
  { id: 'alpha@zoo', enabled: false },
  { id: 'eps@alpha-market', enabled: false },
]

test('dialog: mods by marketplace, then name, case ignored; built-ins last in the CLI order', async ($, on) => {
  expect(await listed($, on, world({ plugins: UNSORTED }))).toEqual([
    'Delta@alpha-market',
    'eps@alpha-market',
    'zeta@alpha-market',
    'alpha@zoo',
    'beta@zoo',
    'cc-plugin-z@builtin',
    'cc-plugin-a@builtin',
  ])
})

test('the status-line dots follow the order of the dialog', { options: { statusStyle: 'dots' } }, async ($, on) => {
  engine(on, world({ plugins: UNSORTED })) // only zeta, the third row, is on
  const draw = statusLine(on)
  const clock = mock.clock(on)
  await start($)
  await clock.advance(0)
  expect(strip(await draw($, 'base'))).toBe('base · Mods ○○●○○')
})
