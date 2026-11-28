/** One installed plugin, as `claude plugin list --json` reports it. */
export type ModEntry = {
  id: string
  enabled: boolean
  /** Built-in plugin (`@builtin`): own group in the dialog, not in the status line. */
  isBuiltin: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'mod-switch': {
      /** Every plugin except mod-switch itself, in the CLI's order. */
      list: Shaped<ModEntry[]>
      /** The plugin being toggled right now, else empty. */
      busy: Shaped<string>
      /** The dialog's last message (an error or a note). */
      message: Shaped<string>
      /** The plugin whose disabling still awaits confirmation, else empty. */
      confirm: Shaped<string>
    }
  }
}
