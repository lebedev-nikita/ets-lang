# ETS-Lang

A TypeScript dialect with first-class syntax for [Effect](https://effect.website). Source files use the `.ets` extension and compile to TypeScript that uses Effect 4.

```ets
effect function getUser(userId: number) {
  const db = Database!
  const user = db.findUser(userId)!
  if (user === null) throw new UserNotFound({ userId })
  return user
}
// (userId: number) => Effect<User, UserNotFound, Database>
```

Status: early prototype. Effect functions and blocks, `!`, `throw`, `try`, `catch`, and `error`, `service` and `layer` declarations type-check with `tsc` and run with Bun and Vite. See [design decisions](docs/decisions.md) for the full language and the reasons behind it.

## Quick start

ETS-Lang is not published yet; the paths below refer to this checkout. [`examples/hello`](examples/hello) is a minimal project, and [`examples/todo`](examples/todo) is a command-line todo manager with services, layers, typed errors, Schema and tests.

**Type checking.** ETS-Lang is a [TypeScript 7.1 content mapper](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-beta/). Install `typescript@7.1.0-beta` and `effect`, and register the mapper in `tsconfig.json` by package name or by a path to this checkout:

```json
{
  "compilerOptions": { "allowImportingTsExtensions": true },
  "contentMappers": [{ "package": "ets-lang", "extensions": [".ets"] }],
  "include": ["src/**/*.ets"]
}
```

```sh
tsc --noEmit --runExternalCode
```

Errors are reported at their positions in `.ets` files. A project cannot use a mapper located in its own directory, so this repository type-checks `.ets` files through the `tsconfig.json` of each example.

**Running with Bun.** Preload the Bun plugin:

```sh
bun --preload ets-lang/bun-preload src/main.ets
```

or add `preload = ["ets-lang/bun-preload"]` to `bunfig.toml`.

**Building and testing with Vite.** Add the plugin to `vite.config.ts`; `.ets` files then work in the dev server, builds and Vitest, including `*.test.ets` test files:

```ts
import { defineConfig } from "vite-plus";
import { ets } from "ets-lang/vite";

export default defineConfig({ plugins: [ets()] });
```

TypeScript itself does not emit JavaScript for content-mapped files, so `tsc` only type-checks them.

## Editors

Type information, errors, go to definition and other language features come from the TypeScript 7.1 language server of the project, `tsc --lsp --stdio`, which runs the content mapper when the client passes `runExternalCode: true` in its initialization options. Highlighting comes from an ETS-Lang grammar for each editor.

TypeScript runs the content mappers of a tsconfig only for the files of its project. For `.ets` files outside any tsconfig, the client registers the content mapper with the `custom/setContentMapperContributions` request. Clients that cannot send it can start `ets-lsp` instead of `tsc --lsp --stdio`: it runs the server of the project's TypeScript and registers the content mapper itself.

**Zed.** Run `just zed`, then `zed: install dev extension` and choose [`editors/zed`](editors/zed). The extension highlights `.ets` with the [tree-sitter-ets](editors/tree-sitter-ets) grammar and starts the server through `ets-lsp` of the project's ets-lang package, with `node` from `PATH`. Settings under `lsp.ets` override the server command (`binary`) and initialization options. Zed keeps a dev extension as a link to its directory, so install it from a checkout that stays in place.

**VS Code.** Run `just vscode`, which packages the extension into `editors/vscode/dist/ets-lang.vsix`, then install it with `code --install-extension editors/vscode/dist/ets-lang.vsix`. The extension runs only in trusted workspaces, because the content mapper executes code from the workspace; `ets.typescriptPath` sets the `tsc` launcher. The extension registers the content mapper of the workspace's ets-lang package for files outside any tsconfig.

## Formatting

`ets-fmt` formats `.ets` files with [oxfmt](https://oxc.rs/docs/guide/usage/formatter), in the style that oxfmt gives TypeScript files:

```sh
ets-fmt [paths...]            # format .ets files in place; paths default to the current directory
ets-fmt --check [paths...]    # list unformatted files
ets-fmt --stdin-filepath src/main.ets < src/main.ets   # format standard input, for editors
```

Options come from the nearest `.oxfmtrc.json` or from the `fmt` section of the Vite+ config, as for `vp fmt`. Directories are searched without files that Git ignores.

**VS Code.** The extension formats `.ets` documents with `ets-fmt` of the workspace's ets-lang package; `ets.formatterPath` sets another script.

**Zed.** Extensions cannot set a formatter, so add it to the project's `.zed/settings.json`:

```json
{
  "languages": {
    "ETS": {
      "formatter": {
        "external": {
          "command": "node_modules/.bin/ets-fmt",
          "arguments": ["--stdin-filepath", "{buffer_path}"]
        }
      }
    }
  }
}
```

This repository's [`.zed/settings.json`](.zed/settings.json) runs `src/+fmt.ts` instead.

## The language

| Syntax                                                 | Meaning                                                | Status      |
| ------------------------------------------------------ | ------------------------------------------------------ | ----------- |
| `effect function`, `effect () =>`, `effect name() { }` | function or method that returns an `Effect`            | implemented |
| `effect { ... }`                                       | inline `Effect.gen` block                              | implemented |
| `x!`                                                   | unwrap a value or propagate its error (`yield*`)       | implemented |
| `throw x`                                              | fail the effect with a typed error                     | implemented |
| `gen(M) { ... }`                                       | inline `M.gen` block for `Option`, `Result` and others | implemented |
| `try x`, `try x!`                                      | effect from code that throws; run it and unwrap        | implemented |
| `error X { ... }`                                      | declare a tagged error                                 | implemented |
| `x! catch (e: X) { ... }`                              | handle errors of `x!` by class                         | implemented |
| `service X { ... }`, `service("key") X { ... }`        | declare a service                                      | implemented |
| `layer(S) X { ... }`, `layer(S) X(params) { ... }`     | declare a service implementation                       | implemented |

TypeScript's non-null assertion and enums are not part of the language.

Each construct translates to ordinary Effect code. The example at the top becomes:

```ts
function getUser(userId: number) {
  return Effect.gen(function* () {
    const db = yield* Database;
    const user = yield* db.findUser(userId);
    if (user === null) return yield* Effect.fail(new UserNotFound({ userId }));
    return user;
  });
}
```

## How it works

[`src/transform.ts`](src/transform.ts) translates an `.ets` file to TypeScript with span mappings and reports language errors. The translation is purely syntactic and keeps line numbers.

- For type checking, TypeScript starts [`src/+contentMapper.ts`](src/+contentMapper.ts) as a separate process, checks the translated code and maps its errors back to the `.ets` source.
- For running, [`src/compile.ts`](src/compile.ts) adds a source map, and the [Bun](src/bun.ts) and [Vite](src/vite.ts) plugins hand the TypeScript to the runtime or bundler.

## Development

Requires [Bun](https://bun.sh), [Node](https://nodejs.org) 26, [Vite+](https://viteplus.dev) (`vp`) and [Just](https://just.systems).

```sh
just test                          # run the tests
just check                         # format, lint and type-check the sources and the example
just run examples/hello/main.ets   # run an .ets file with Bun
just tsc -p path/to/tsconfig.json  # type-check a project with .ets files
```
