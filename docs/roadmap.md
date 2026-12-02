# Roadmap

Where development paused, and what comes next. Accepted design lives in [decisions.md](decisions.md); this file keeps the open work, so that it can be picked up later.

## State

- TS Plus is TypeScript with optional syntax features, enabled per project in `contentMappers[].options.features` of `tsconfig.json` (decisions 1, 22, 23). The language was called ETS-Lang before; the GitHub repository still has that name.
- Implemented features: `effect` (decisions 2–13) and `defer` (decision 25).
- Reserved in every `.tsp` file: the non-null assertion `x!` and the name `_` (decision 24).
- Tooling: the content mapper, Bun and Vite plugins, `tsplus-fmt` (oxfmt), `tsplus-lsp`, and editor extensions for Zed (tree-sitter) and VS Code (TextMate).

## Discussion queue

The author prefers to discuss these one at a time, then implement.

1. **`try`/`finally` in effect functions.** In `Effect.gen`, `finally` runs only when the generator returns: Effect 4 does not resume it after a failure or an interruption, so cleanup in `finally` is silently skipped. Options: make `finally` in effect functions a language error that suggests `defer`, or translate it to a finalizer like `defer`.
2. **`_` lambdas**, such as `users.find(_.id == id)`. `_` is already reserved. Open: where the lambda ends (the nearest enclosing argument, or the nearest expression that is not a member access or an operator); whether several `_` are one parameter or several; whether `==` in the example is meant, or `===`.
3. **Immutable parameters.** Decided: a parameter without `mut` cannot be reassigned and its value is deeply read-only. Open: parameters without a type annotation, whose type the translator cannot wrap; how a deeply read-only type treats classes, `Map`, `Set` and functions; whether passing a read-only value where a mutable one is expected should fail.

## Backlog

- A type-aware check: calls of methods that may throw, and effects that are created but not run with `!`. The translator must stay syntactic, so this needs a separate pass with the type checker.
- A publishing build: the package ships `.ts` files, and Node does not strip types under `node_modules`.
- Syntax for naming effect functions (postponed by the author).
- Hovers show `__tsp_Effect.Effect<...>` in files that do not import `Effect` themselves.
- The Bun and Vite plugins and `tsplus-fmt` read features from the nearest `tsconfig.json` and do not follow `extends`.
- `this` inside effect functions and methods: the body runs in `function* () {}`; check whether `this` survives.

## Housekeeping

- Editor extensions installed on the author's machine still have the old ETS-Lang ids (`ets` in Zed, `ets-lang.ets-lang` in VS Code). Remove them and install the new ones: `just zed`, then `zed: install dev extension` from the main checkout, and `just vscode`, then `code --install-extension editors/vscode/dist/tsplus.vsix`.
- Zed builds the grammar from GitHub at the `rev` in `editors/zed/extension.toml`. After changing `editors/tree-sitter-tsplus`, point `rev` at a pushed commit that contains the change.

## Workflow

- One branch per task; rebase on `origin/main`, merge with `--no-ff` into `main` and push.
- The author writes in Russian; repository documents are in English.
