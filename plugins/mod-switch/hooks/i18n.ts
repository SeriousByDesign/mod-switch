// UI texts per language. TABLE below is the one list of languages: Lang is
// derived from it. To add a language:
//   1. add a table `const xx: Texts = { … }` with every key of `en`
//      (the type checker names any key missing),
//   2. add it to TABLE,
//   3. list its code under userConfig.language.options in plugin.json, so
//      /mods set and `claude plugin configure` accept it,
//   4. name it in the README's Language section.

/** A language code with a table in TABLE. */
export type Lang = keyof typeof TABLE

const en = {
  commandDescription: 'Toggle mods (dialog), directly: /mods <id>, options: /mods set',
  paneTitle: 'Mods',
  help: '↑↓ select · Enter on/off · Esc close',
  loading: 'Loading list …',
  noPlugins: 'No other mods installed.',
  builtinGroup: 'built-in',
  confirmTag: '  ⚠ confirm',
  notFound: (name: string) => `No installed mod “${name}”.`,
  ambiguous: (name: string, ids: string) => `⚠ “${name}” matches several mods: ${ids}. Use the full id.`,
  oneName: (words: string) => `⚠ /mods takes one mod name, not “${words}”.`,
  // Every warning starts with "⚠": the dialog draws those in the warning color.
  refused: (verb: string, name: string, detail: string) => `⚠ Refused (${verb} ${name}): ${detail}`,
  toggled: (name: string, isNowOn: boolean) =>
    `${name} ${isNowOn ? 'enabled' : 'disabled'}, reloading plugins.`,
  confirmPrompt: (name: string, reason: string) =>
    `⚠ Disable ${name}? ${reason}. Press Enter again to confirm.`,
  confirmCommand: (name: string, reason: string, arg: string) =>
    `⚠ ${name} not disabled: ${reason}. Confirm with /mods ${arg} --yes`,
  reasonPluginAuthoring: 'this removes the tools for building mods',
  alreadyRunning: (name: string) => `⚠ ${name} is being switched right now. Try again in a moment.`,
  reloadRefused: (err: string) => `/reload-plugins refused: ${err}`,
  noBinary: '⚠ claude CLI not found (looked on PATH and in ~/.local/bin)',
  badCliOutput: (what: string) => `⚠ Unexpected output from claude ${what}`,
  optionsHeader: 'Options (change with /mods set <option>=<value>):',
  noOptions: 'mod-switch has no options to set.',
  unknownOption: (key: string, keys: string) => `⚠ No option “${key}”. Options: ${keys}`,
  badValue: (key: string, value: string, allowed: string) =>
    `⚠ “${value}” is not a value of ${key}. Allowed: ${allowed}`,
  missingValue: (key: string, allowed: string) => `⚠ ${key} needs a value: /mods set ${key}=<${allowed}>`,
  optionSet: (key: string, value: string) => `${key} set to ${value}, reloading plugins.`,
  optionUnchanged: (key: string, value: string) => `${key} is already ${value}.`,
  optionRefused: (key: string, detail: string) => `⚠ ${key} not changed: ${detail}`,
  extraWords: (extra: string) => `⚠ Too many words for /mods set: “${extra}”. Use /mods set <option>=<value>`,
  optionsUnreadable: (detail: string) => `⚠ mod-switch's options could not be read: ${detail}`,
}

export type Texts = typeof en

const de: Texts = {
  commandDescription: 'Mods an-/ausschalten (Dialog), direkt: /mods <id>, Optionen: /mods set',
  paneTitle: 'Mods',
  help: '↑↓ wählen · Enter an/aus · Esc schließen',
  loading: 'Lade Liste …',
  noPlugins: 'Keine weiteren Mods installiert.',
  builtinGroup: 'eingebaut',
  confirmTag: '  ⚠ bestätigen',
  notFound: name => `Kein Mod „${name}“ installiert.`,
  ambiguous: (name, ids) => `⚠ „${name}“ passt auf mehrere Mods: ${ids}. Bitte die volle ID angeben.`,
  oneName: words => `⚠ /mods nimmt einen Mod-Namen, nicht „${words}“.`,
  refused: (verb, name, detail) => `⚠ Abgelehnt (${verb} ${name}): ${detail}`,
  toggled: (name, isNowOn) => `${name} ${isNowOn ? 'aktiviert' : 'deaktiviert'}, Plugins werden neu geladen.`,
  confirmPrompt: (name, reason) => `⚠ ${name} abschalten? ${reason}. Nochmal Enter zum Bestätigen.`,
  confirmCommand: (name, reason, arg) =>
    `⚠ ${name} nicht abgeschaltet: ${reason}. Bestätigen mit /mods ${arg} --yes`,
  reasonPluginAuthoring: 'damit fallen die Werkzeuge zum Bauen von Mods weg',
  alreadyRunning: name => `⚠ ${name} wird gerade umgeschaltet. Gleich noch einmal versuchen.`,
  reloadRefused: err => `/reload-plugins abgelehnt: ${err}`,
  noBinary: '⚠ claude-CLI nicht gefunden (gesucht im PATH und in ~/.local/bin)',
  badCliOutput: what => `⚠ Unerwartete Ausgabe von claude ${what}`,
  optionsHeader: 'Optionen (ändern mit /mods set <Option>=<Wert>):',
  noOptions: 'mod-switch hat keine Optionen.',
  unknownOption: (key, keys) => `⚠ Keine Option „${key}“. Optionen: ${keys}`,
  badValue: (key, value, allowed) => `⚠ „${value}“ ist kein Wert von ${key}. Erlaubt: ${allowed}`,
  missingValue: (key, allowed) => `⚠ ${key} braucht einen Wert: /mods set ${key}=<${allowed}>`,
  optionSet: (key, value) => `${key} auf ${value} gesetzt, Plugins werden neu geladen.`,
  optionUnchanged: (key, value) => `${key} ist schon ${value}.`,
  optionRefused: (key, detail) => `⚠ ${key} nicht geändert: ${detail}`,
  extraWords: extra => `⚠ Zu viele Wörter für /mods set: „${extra}“. Richtig: /mods set <Option>=<Wert>`,
  optionsUnreadable: detail => `⚠ Optionen von mod-switch nicht lesbar: ${detail}`,
}

const TABLE = { en, de } satisfies Record<string, Texts>

/** A code with its own translation table: inherited keys such as "toString" are not languages. */
function isLang(code: unknown): code is Lang {
  return typeof code === 'string' && Object.hasOwn(TABLE, code)
}

/** Language from a locale string such as "de_DE.UTF-8", or undefined. */
function fromLocale(locale: string | undefined): Lang | undefined {
  const code = locale?.slice(0, 2).toLowerCase()
  return isLang(code) ? code : undefined
}

/** "C", "C.UTF-8" and "POSIX" name no language: they count as unset. */
function isUnset(locale: string): boolean {
  return locale === '' || locale === 'C' || locale === 'POSIX' || locale.startsWith('C.')
}

/**
 * Order: the plugin option (unless "auto"), then the locale variables in the
 * order given (register passes LANGUAGE, LC_ALL, LC_MESSAGES, LANG), then
 * English. A variable may hold a colon list, as LANGUAGE does ("fr:de"): its
 * entries are tried in order. An entry naming a language without a table
 * ("fr_FR.UTF-8") is skipped, as is "C"/"POSIX": the next one decides. Unlike
 * gettext, LANGUAGE is honoured under the C locale too.
 */
export function pickLang(option: unknown, locales: readonly (string | undefined)[]): Lang {
  if (isLang(option)) return option
  for (const locale of locales) {
    for (const entry of (locale ?? '').split(':')) {
      const lang = isUnset(entry) ? undefined : fromLocale(entry)
      if (lang) return lang
    }
  }
  return 'en'
}

export function texts(lang: Lang): Texts {
  return TABLE[lang]
}
