/**
 * One installed mod, or a built-in plugin. `id` and `enabled` come from `claude plugin list --json`;
 * `isBuiltin` is mod-switch's own.
 */
export type ModEntry = {
  id: string
  enabled: boolean
  /**
   * Derived by mod-switch from the id's `@builtin` suffix, not reported by the
   * CLI. Built-in plugins get their own group in the dialog and are left out of
   * the status line.
   */
  isBuiltin: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'mod-switch': {
      /** Every mod except mod-switch itself, by marketplace and name, then every built-in plugin. */
      list: Shaped<ModEntry[]>
      /** True once a list read has succeeded: an empty list is then empty, not still loading. */
      loaded: Shaped<boolean>
      /** The plugin being toggled right now, else empty. */
      busy: Shaped<string>
      /** The dialog's last message (an error or a note). */
      message: Shaped<string>
      /** The plugin whose disabling still awaits confirmation, else empty. */
      confirm: Shaped<string>
    }
  }
}
