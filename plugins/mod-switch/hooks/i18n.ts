// UI texts per language. To add a language, add an entry with the same keys
// and list its code under userConfig.language.options in plugin.json.

export type Lang = 'en' | 'de'

const en = {
  commandDescription: 'Toggle plugins (dialog), directly: /mods <id>, options: /mods set',
  paneTitle: 'Mods',
  help: '↑↓ select · Enter on/off · Esc close',
  loading: 'Loading list …',
  builtinGroup: 'built-in',
  confirmTag: '  ⚠ confirm',
  notFound: (name: string) => `No installed plugin “${name}”.`,
  // Every warning starts with "⚠": the dialog draws those in the warning color.
  refused: (verb: string, name: string, detail: string) => `⚠ Refused (${verb} ${name}): ${detail}`,
  toggled: (name: string, isNowOn: boolean) =>
    `${name} ${isNowOn ? 'enabled' : 'disabled'}, reloading plugins.`,
  confirmPrompt: (name: string, reason: string) =>
    `⚠ Disable ${name}? ${reason}. Press Enter again to confirm.`,
  confirmCommand: (name: string, reason: string, arg: string) =>
    `⚠ ${name} not disabled: ${reason}. Confirm with /mods ${arg} --yes`,
  reasonPluginAuthoring: 'this removes the tools for building mods',
  reloadRefused: (err: string) => `/reload-plugins refused: ${err}`,
  noBinary: '⚠ claude CLI not found (looked on PATH and in ~/.local/bin)',
  optionsHeader: 'Options (change with /mods set <option>=<value>):',
  noOptions: 'mod-switch has no options to set.',
  unknownOption: (key: string, keys: string) => `⚠ No option “${key}”. Options: ${keys}`,
  badValue: (key: string, value: string, allowed: string) =>
    `⚠ “${value}” is not a value of ${key}. Allowed: ${allowed}`,
  missingValue: (key: string, allowed: string) => `⚠ ${key} needs a value: /mods set ${key}=<${allowed}>`,
  optionSet: (key: string, value: string) => `${key} set to ${value}, reloading plugins.`,
  optionUnchanged: (key: string, value: string) => `${key} is already ${value}.`,
  optionRefused: (key: string, detail: string) => `⚠ ${key} not changed: ${detail}`,
}

export type Texts = typeof en

const de: Texts = {
  commandDescription: 'Mods an-/ausschalten (Dialog), direkt: /mods <id>, Optionen: /mods set',
  paneTitle: 'Mods',
  help: '↑↓ wählen · Enter an/aus · Esc schließen',
  loading: 'Lade Liste …',
  builtinGroup: 'eingebaut',
  confirmTag: '  ⚠ bestätigen',
  notFound: name => `Kein installiertes Plugin „${name}“.`,
  refused: (verb, name, detail) => `⚠ Abgelehnt (${verb} ${name}): ${detail}`,
  toggled: (name, isNowOn) => `${name} ${isNowOn ? 'aktiviert' : 'deaktiviert'}, Plugins werden neu geladen.`,
  confirmPrompt: (name, reason) => `⚠ ${name} abschalten? ${reason}. Nochmal Enter zum Bestätigen.`,
  confirmCommand: (name, reason, arg) =>
    `⚠ ${name} nicht abgeschaltet: ${reason}. Bestätigen mit /mods ${arg} --yes`,
  reasonPluginAuthoring: 'damit fallen die Werkzeuge zum Bauen von Mods weg',
  reloadRefused: err => `/reload-plugins abgelehnt: ${err}`,
  noBinary: '⚠ claude-CLI nicht gefunden (gesucht im PATH und in ~/.local/bin)',
  optionsHeader: 'Optionen (ändern mit /mods set <Option>=<Wert>):',
  noOptions: 'mod-switch hat keine Optionen.',
  unknownOption: (key, keys) => `⚠ Keine Option „${key}“. Optionen: ${keys}`,
  badValue: (key, value, allowed) => `⚠ „${value}“ ist kein Wert von ${key}. Erlaubt: ${allowed}`,
  missingValue: (key, allowed) => `⚠ ${key} braucht einen Wert: /mods set ${key}=<${allowed}>`,
  optionSet: (key, value) => `${key} auf ${value} gesetzt, Plugins werden neu geladen.`,
  optionUnchanged: (key, value) => `${key} ist schon ${value}.`,
  optionRefused: (key, detail) => `⚠ ${key} nicht geändert: ${detail}`,
}

const TABLE: Record<Lang, Texts> = { en, de }

/** Language from a locale string such as "de_DE.UTF-8", or undefined. */
function fromLocale(locale: string | undefined): Lang | undefined {
  const code = locale?.slice(0, 2).toLowerCase()
  return code && code in TABLE ? (code as Lang) : undefined
}

/**
 * Order: the plugin option (unless "auto"), then LC_ALL, LC_MESSAGES, LANG
 * (POSIX precedence; "C"/"POSIX" count as unset), then English.
 */
export function pickLang(option: unknown, locales: readonly (string | undefined)[]): Lang {
  if (typeof option === 'string' && option in TABLE) return option as Lang
  for (const locale of locales) {
    if (!locale || locale === 'C' || locale === 'POSIX' || locale.startsWith('C.')) continue
    return fromLocale(locale) ?? 'en'
  }
  return 'en'
}

export function texts(lang: Lang): Texts {
  return TABLE[lang]
}
