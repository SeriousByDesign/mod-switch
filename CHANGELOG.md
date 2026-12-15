# Changelog

All notable changes to mod-switch are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.6.0] - 2026-12-15

### Added

- `CONTRIBUTING.md`: how to load a local copy, type-check and run the tests. The test suite is now part of the repository.

### Changed

- `/mods`, `/mods <name>` and the status line cover only mods: plugins whose `hooks/hooks.json` names a hooks module. Skills and other plugins stay with `/plugin`. Built-in plugins keep their own group, and a plugin whose files can't be read is still listed.
- Mods are grouped by marketplace and sorted by name.
- The language follows `LANGUAGE` (a colon list such as `fr:de`, tried in order), then `LC_ALL`, `LC_MESSAGES` and `LANG`, and skips languages mod-switch has no texts for. For example, `LC_ALL=fr_FR.UTF-8` with `LANG=de_DE.UTF-8` now gives German; before, it gave English.
- In the status line a disabled mod is a red ○ instead of a red ●, so on and off can be told apart without colour.

### Removed

- The undocumented `--ja` alias for `--yes`. `/mods <name> --ja` now asks for confirmation like a plain `/mods <name>`.

### Fixed

- A `claude` CLI call that hangs, or a session that ends during a toggle, no longer leaves the `/mods` dialog locked. Every CLI call times out after 25 seconds.
- A quick double Enter, or `/mods <name>` while a toggle is running, no longer sends duplicate or conflicting enable/disable calls.
- A toggle enables or disables based on the plugin's state at that moment, not on a row drawn earlier.
- A successful toggle always reloads the plugins and reports success, even when reading the list afterwards fails. Several toggles in quick succession reload once. If Claude Code refuses the reload, a warning says so.
- `/mods <name>` reports a missing or failing `claude` CLI as such, instead of saying the plugin isn't installed.
- `/mods <name>` matches names regardless of case, and lists the candidates instead of guessing when several plugins match. Extra words are rejected.
- `/mods set` splits at the first `=` (so values may contain one), allows spaces around it, rejects extra words, and reports an unreadable option list as such.
- A failed `/mods set` write through the CLI names the option once, without a doubled ⚠ or an "Error:" prefix.
- When a settings write is refused by Claude Code, a policy or you, mod-switch no longer writes it another way through the CLI.
- Unset options show their declared default instead of "undefined" or nothing.
- Unexpected or malformed CLI output gives one clear error. Plugin ids are shown without terminal control characters.
- The dialog says "No other mods installed." instead of showing "Loading list …" forever.
- The status line follows plugins switched on or off outside mod-switch (with `/plugin` or from a shell) within a second or two.
- Names such as `toString` are no longer taken for a language.

## [0.5.1] - 2026-11-29

### Changed

- A successful toggle shows as a toast; warnings stay in the dialog.
