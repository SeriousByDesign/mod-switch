# mod-switch

A Claude Code mod that turns installed mods on and off without going through `/plugin`.

![mod-switch demo: toggling a mod in the /mods dialog, then switching the status line between dots and count](docs/demo.gif)

- **`/mods`** opens a dialog listing every mod, grouped by marketplace: ● green = enabled, ● red = disabled. Arrow keys select, Enter toggles, Esc closes. A mod is a plugin whose `hooks/hooks.json` names a hooks module; skills and other plugins stay with `/plugin`. Built-in plugins (`@builtin`) are listed in their own group.
- **`/mods <name>`** toggles one mod directly, e.g. `/mods skins`.
- **`/mods set`** lists and changes mod-switch's own options, e.g. `/mods set statusStyle=count` (see [Changing options](#changing-options)).
- **Status line:** ` · Mods ●●…` is appended to your existing status line, one dot per installed mod, a green ● when it is on and a red ○ when it is off (built-in plugins and mod-switch itself are left out to keep it short). With more than 8 mods it switches to a count like ` · Mods 12/20`; see [Status line style](#status-line-style).

After a toggle the mod runs `/reload-plugins` itself, so the change takes effect without restarting.

Disabling `plugin-authoring` asks for confirmation first (a second Enter in the dialog, or `/mods plugin-authoring --yes`), since it provides the tools for building mods. mod-switch never lists itself, so it can't switch itself off.

## Why not just `/plugin`?
 
`/plugin` is the place to install, update, configure and remove plugins, and to manage marketplaces. mod-switch doesn't replace it. It covers the one thing you do far more often: switching mods you already have on and off.
 
- **One step instead of several.** With `/plugin` you open the menu, find the mod, toggle it, close the menu and run `/reload-plugins`. With mod-switch it's `/mods <name>`, or Enter in the dialog. The reload happens on its own.
- **See everything at once.** The dialog shows every installed mod with its state in one list. The status line keeps showing it while you work, so you can tell what's active without opening a menu.
- **Made for switching per task.** Turn off mods you don't need right now: no hooks, panels or tools from them, and none of the skills they bring along. Turn them back on when you need them.
- **Handy when building mods.** Switching your own mod or a test mod off and on becomes one command.
- **Guard rails.** It asks before disabling `plugin-authoring` and never offers to switch itself off.
 
Use `/plugin` to install and remove plugins, and mod-switch for switching mods day to day.
 
## Install
 
At the prompt of a Claude Code terminal session:
 
```
/plugin install mod-switch --marketplace SeriousByDesign/mod-switch
```
 
Claude Code reloads its plugins after the install; if it asks you to, run `/reload-plugins`. Then `/mods` works.
 
From a shell:
 
```
claude plugin install mod-switch --marketplace SeriousByDesign/mod-switch
```
 
Then start a new session, or run `/reload-plugins` in one that's already open.
 
Either way, the install may report that two options aren't set yet. Both default to `auto`, so you can ignore that; see [Changing options](#changing-options) to set them.
 
Both commands add the `mod-switch` marketplace and install the mod as `mod-switch@mod-switch` for your user. You don't need to clone the repository. If you'd like to read the code first (a mod runs code inside Claude Code), clone it and install from your copy; Claude Code then loads the mod from that folder, so keep it:
 
```
git clone https://github.com/SeriousByDesign/mod-switch
claude plugin install mod-switch --marketplace ./mod-switch
```
 
### Update and remove
 
Auto-update is off for marketplaces like this one. To update:
 
```
claude plugin update mod-switch@mod-switch
```
 
or turn auto-update on for `mod-switch` on the **Marketplaces** tab in `/plugin`. If you installed from a clone, update with `git pull` in that folder, then start a new session or run `/reload-plugins`.
 
To remove the mod:
 
```
claude plugin uninstall mod-switch@mod-switch
```
 
To remove the `mod-switch` marketplace as well, run `claude plugin marketplace remove mod-switch`; it uninstalls the mod too.
 
## Language
 
The dialog speaks English and German. By default (`auto`) it follows `LANGUAGE` (a colon list such as `fr:de`, tried in order), then `LC_ALL`, `LC_MESSAGES` and `LANG`. A language it has no texts for is skipped, so `LC_ALL=fr_FR.UTF-8` with `LANG=de_DE.UTF-8` gives German; with none left, it falls back to English. To pick one yourself, run `/mods set language=de` (or `en`, `auto`), or from a shell:
 
```
claude plugin configure mod-switch
```
 
Other languages are welcome. Adding one takes four steps:
 
1. In `plugins/mod-switch/hooks/i18n.ts`, add a table `const xx: Texts = { … }` with every key of the English one; the type checker names any key that is missing.
2. Add it to `TABLE` in the same file. The list of supported languages comes from there.
3. Add its code to `userConfig.language.options` in `plugins/mod-switch/.claude-plugin/plugin.json`, so `/mods set` and `claude plugin configure` accept it.
4. Name the language in the first sentence of this section.
 
## Status line style
 
The `statusStyle` option decides how the status line shows your mods:
 
- `auto` (default): one dot per mod up to 8 mods, then the count
- `dots`: always one dot per mod, a green ● for on and a red ○ for off
- `count`: always enabled/installed, e.g. `Mods 3/5`; green when all are on, yellow when some are off, red when all are off
 
## Changing options
 
Every option can be changed from inside Claude Code:
 
```
/mods set                      # list options, current values and allowed values
/mods set statusStyle=count    # or: /mods set statusStyle count
/mods set language=de
/mods style dots               # short for /mods set statusStyle=dots
```
 
Only the values that `plugin.json` declares are accepted; anything else is refused with the allowed list. After a change the plugins reload. From a shell:
 
```
claude plugin configure mod-switch                                          # show options
echo '{"statusStyle":"count"}' | claude plugin configure mod-switch --values-stdin
```
 
## How it works
 
Toggling uses the Claude Code CLI (`claude plugin enable/disable`), found on `PATH` or in `~/.local/bin`. It changes `enabledPlugins` in your user settings, just like `/plugin` does. Re-enabling a mod that was on by default leaves an explicit `true` entry behind; that is harmless.
 
mod-switch lists installed mods only. A mod loaded for one session with `--plugin-dir` isn't installed, so it doesn't appear and can't be toggled. A mod you install while a session is running shows up the next time you open `/mods`; the status line follows from then on.
 
The status line and the dialog are terminal features; other surfaces don't draw them.
 
## Requirements
 
Claude Code 2.1.292 or later with mod (hooks module) support; tested with 2.1.346.
 
## Contributing
 
To load your copy locally, type-check and run the tests, see [CONTRIBUTING.md](CONTRIBUTING.md). What changed between versions is in [CHANGELOG.md](CHANGELOG.md).
 
## License
 
MIT