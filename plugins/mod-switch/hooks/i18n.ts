// UI texts per language. To add a language, add an entry with the same keys
// and list its code under userConfig.language.options in plugin.json.

export type Lang = 'en' | 'de'

const en = {
  commandDescription: 'Toggle plugins (dialog), or directly: /mods <id>',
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
}

export type Texts = typeof en

const de: Texts = {
  commandDescription: 'Mods an-/ausschalten (Dialog), oder direkt: /mods <id>',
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
