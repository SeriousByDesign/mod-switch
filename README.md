# mod-switch

A Claude Code mod that turns installed plugins on and off without going through `/plugin`.

- **`/mods`** opens a dialog listing every plugin: ● green = enabled, ● red = disabled. Arrow keys select, Enter toggles, Esc closes. Built-in plugins (`@builtin`) are listed in their own group.
- **`/mods <name>`** toggles one plugin directly, e.g. `/mods frontend-design`.
- **Status line:** ` · Mods ●●…` is appended to your existing status line, one dot per installed plugin (built-in plugins are left out to keep it short).

After a toggle the mod runs `/reload-plugins` itself, so the change takes effect without restarting.

Disabling `plugin-authoring` asks for confirmation first (a second Enter in the dialog, or `/mods plugin-authoring --yes`), since it provides the tools for building mods. mod-switch never lists itself, so it can't switch itself off.

## Why not just `/plugin`?

`/plugin` is the place to install, update, configure and remove plugins, and to manage marketplaces. mod-switch doesn't replace it. It covers the one thing you do far more often: switching plugins you already have on and off.

- **One step instead of several.** With `/plugin` you open the menu, find the plugin, toggle it, close the menu and run `/reload-plugins`. With mod-switch it's `/mods <name>`, or Enter in the dialog. The reload happens on its own.
- **See everything at once.** The dialog shows every installed plugin with its state in one list. The status line keeps showing it while you work, so you can tell what's active without opening a menu.
- **Made for switching per task.** Turn off plugins you don't need right now: fewer skills, hooks and tool definitions loaded, less context used, and no skill triggering when you don't want it. Turn them back on when you need them.
- **Handy when building mods.** Switching your own mod or a test plugin off and on becomes one command.
- **Guard rails.** It asks before disabling `plugin-authoring` and never offers to switch itself off.

Use `/plugin` to install and remove plugins, and mod-switch for everyday switching.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install mod-switch --marketplace SeriousByDesign/mod-switch
```

From a shell:

```
claude plugin install mod-switch --marketplace SeriousByDesign/mod-switch
```

## Language

The dialog speaks English and German. By default (`auto`) it follows `LC_ALL`, `LC_MESSAGES` or `LANG` and falls back to English. To pick one yourself:

```
claude plugin configure mod-switch
```

Other languages are welcome: add a table to `plugins/mod-switch/hooks/i18n.ts` and its code to `userConfig.language.options` in `plugin.json`.

## How it works

Toggling uses the Claude Code CLI (`claude plugin enable/disable`), found on `PATH` or in `~/.local/bin`. It changes `enabledPlugins` in your user settings, just like `/plugin` does. Re-enabling a plugin that was on by default leaves an explicit `true` entry behind; that is harmless.

The status line and the dialog are terminal features; other surfaces don't draw them.

## Requirements

A Claude Code version with mod (hooks module) support.

## License

MIT
