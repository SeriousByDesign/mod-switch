# Contributing to mod-switch

mod-switch is a Claude Code mod: a hooks module in `plugins/mod-switch/hooks/`, typed against the API that Claude Code itself provides. It has no npm dependencies and no build step.

You need Claude Code (a version with mod support) and, for type-checking, Node.js with `npx`.

## Load your copy locally

If mod-switch is installed from the marketplace, switch that copy off first so the two don't run side by side:

```
claude plugin disable mod-switch@mod-switch
claude --plugin-dir plugins/mod-switch
```

Run `/reload-plugins` in the session after editing a file. When you're done, turn the installed copy back on with `claude plugin enable mod-switch@mod-switch`.

Loading the mod also writes its type declarations to `plugins/mod-switch/.claude-plugin/types/`, for the Claude Code version you run. That folder is git-ignored, and the type-check below needs it.

## Type-check

On a fresh clone, load the mod once as above (start `claude --plugin-dir plugins/mod-switch`, then exit) so the type declarations exist. Then, from the repository root:

```
npx -p typescript tsc -p plugins/mod-switch
```

This checks `hooks/`, `types/` and `tests/` against `plugins/mod-switch/tsconfig.json`, which extends the configuration Claude Code generates. TypeScript 5.4 or newer is needed. Without the generated folder, `tsc` stops with "Cannot read file …/.claude-plugin/types/tsconfig.json": load the mod once and run it again.

## Test

```
claude plugin test plugins/mod-switch
```

This runs every `*.test.ts` and `*.test.tsx` under `plugins/mod-switch/tests/`, in an environment like the one the mod runs in. The tests use a fake `claude` CLI, so they don't touch your installed plugins or settings. Read the whole output, not only the pass/fail count: the runner also prints advice lines.

Before you send a change, also check that the plugin still validates:

```
claude plugin validate plugins/mod-switch
```

## Adding a language

Follow the four steps in the README's [Language](README.md#language) section, then type-check and run the tests.

The texts live in `plugins/mod-switch/hooks/i18n.ts`. Every table is declared against the English one, as in `const de: Texts = { … }`, so translations can't drift: the type-check names any key a language is missing, and any key the English table doesn't have. When you add or rename a text, change it in every table in the same commit.
