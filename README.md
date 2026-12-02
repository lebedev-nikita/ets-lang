# TS Plus

TypeScript with optional syntax features. Source files use the `.tsp` extension and compile to TypeScript; a project enables each feature separately in `tsconfig.json`, and a `.tsp` file without enabled features is plain TypeScript.

The first feature, `effect`, gives first-class syntax for [Effect](https://effect.website) 4:

```tsplus
effect function getUser(userId: number) {
  const db = Database!
  const user = db.findUser(userId)!
  if (user === null) throw new UserNotFound({ userId })
  return user
}
// (userId: number) => Effect<User, UserNotFound, Database>
```

Status: early prototype, with one feature. Effect functions and blocks, `!`, `throw`, `try`, `catch`, and `error`, `service` and `layer` declarations type-check with `tsc` and run with Bun and Vite. See [design decisions](docs/decisions.md) for the full language and the reasons behind it.

## Quick start

TS Plus is not published yet; the paths below refer to this checkout. [`examples/hello`](examples/hello) is a minimal project, and [`examples/todo`](examples/todo) is a command-line todo manager with services, layers, typed errors, Schema and tests.

**Type checking.** TS Plus is a [TypeScript 7.1 content mapper](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-beta/). Install `typescript@7.1.0-beta` and `effect`, and register the mapper in `tsconfig.json` by package name or by a path to this checkout. Its `features` option lists the enabled features:

```json
{
  "compilerOptions": { "allowImportingTsExtensions": true },
  "contentMappers": [
    { "package": "tsplus", "extensions": [".tsp"], "options": { "features": ["effect"] } }
  ],
  "include": ["src/**/*.tsp"]
}
```

```sh
tsc --noEmit --runExternalCode
```

Errors are reported at their positions in `.tsp` files. A project cannot use a mapper located in its own directory, so this repository type-checks `.tsp` files through the `tsconfig.json` of each example.

**Running with Bun.** Preload the Bun plugin:

```sh
bun --preload tsplus/bun-preload src/main.tsp
```

or add `preload = ["tsplus/bun-preload"]` to `bunfig.toml`.

**Building and testing with Vite.** Add the plugin to `vite.config.ts`; `.tsp` files then work in the dev server, builds and Vitest, including `*.test.tsp` test files:

```ts
import { defineConfig } from "vite-plus";
import { tsplus } from "tsplus/vite";

export default defineConfig({ plugins: [tsplus()] });
```

TypeScript itself does not emit JavaScript for content-mapped files, so `tsc` only type-checks them. The Bun and Vite plugins and `tsplus-fmt` take the features of a file from the nearest `tsconfig.json` with a `.tsp` entry in `contentMappers`; they do not follow `extends`.

## Editors

Type information, errors, go to definition and other language features come from the TypeScript 7.1 language server of the project, `tsc --lsp --stdio`, which runs the content mapper when the client passes `runExternalCode: true` in its initialization options. Highlighting comes from a TS Plus grammar for each editor.

TypeScript runs the content mappers of a tsconfig only for the files of its project. `.tsp` files outside any tsconfig have no enabled features, so they are plain TypeScript. For them, the client registers the content mapper with the `custom/setContentMapperContributions` request. Clients that cannot send it can start `tsplus-lsp` instead of `tsc --lsp --stdio`: it runs the server of the project's TypeScript and registers the content mapper itself.

**Zed.** Run `just zed`, then `zed: install dev extension` and choose [`editors/zed`](editors/zed). The extension highlights `.tsp` with the [tree-sitter-tsplus](editors/tree-sitter-tsplus) grammar and starts the server through `tsplus-lsp` of the project's tsplus package, with `node` from `PATH`. Settings under `lsp.tsp` override the server command (`binary`) and initialization options. Zed keeps a dev extension as a link to its directory, so install it from a checkout that stays in place.

**VS Code.** Run `just vscode`, which packages the extension into `editors/vscode/dist/tsplus.vsix`, then install it with `code --install-extension editors/vscode/dist/tsplus.vsix`. The extension runs only in trusted workspaces, because the content mapper executes code from the workspace; `tsplus.typescriptPath` sets the `tsc` launcher. The extension registers the content mapper of the workspace's tsplus package for files outside any tsconfig.

## Formatting

`tsplus-fmt` formats `.tsp` files with [oxfmt](https://oxc.rs/docs/guide/usage/formatter), in the style that oxfmt gives TypeScript files:

```sh
tsplus-fmt [paths...]            # format .tsp files in place; paths default to the current directory
tsplus-fmt --check [paths...]    # list unformatted files
tsplus-fmt --stdin-filepath src/main.tsp < src/main.tsp   # format standard input, for editors
```

Options come from the nearest `.oxfmtrc.json` or from the `fmt` section of the Vite+ config, as for `vp fmt`. Directories are searched without files that Git ignores.

**VS Code.** The extension formats `.tsp` documents with `tsplus-fmt` of the workspace's tsplus package; `tsplus.formatterPath` sets another script.

**Zed.** Extensions cannot set a formatter, so add it to the project's `.zed/settings.json`:

```json
{
  "languages": {
    "TS Plus": {
      "formatter": {
        "external": {
          "command": "node_modules/.bin/tsplus-fmt",
          "arguments": ["--stdin-filepath", "{buffer_path}"]
        }
      }
    }
  }
}
```

This repository's [`.zed/settings.json`](.zed/settings.json) runs `src/+fmt.ts` instead.

## Features

| Feature  | Syntax                    | Status      |
| -------- | ------------------------- | ----------- |
| `effect` | first-class Effect syntax | implemented |
| `defer`  | `defer x` and `defer { }` | implemented |

Features are independent: each can be enabled without the others, and no two features claim the same syntax. TS Plus reserves the TypeScript syntax that features give a new meaning, so enabling a feature never changes what existing code means: the non-null assertion `x!` and the name `_` are errors in every `.tsp` file. Candidates for the next features are `_` lambdas such as `users.find(_.id == id)`, and parameters that cannot be reassigned by default; see [design decisions](docs/decisions.md#candidate-features).

### `effect`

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

Enums are not part of the language with `effect` enabled.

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

### `defer`

`defer x;` and `defer { ... }` run code when the enclosing block exits, normally, by an exception or, in effect functions, by a failure or an interruption. Several `defer`s run in reverse order:

```tsplus
function copy(from: string, to: string) {
  const input = open(from);
  defer input.close();
  const output = open(to);
  defer output.close();
  pipe(input, output);
}
```

Outside effect functions, `defer` becomes a `using` declaration; in effect functions, an Effect finalizer. See [decision 25](docs/decisions.md#25-defer-runs-code-on-exit-from-its-block).

## How it works

[`src/transform.ts`](src/transform.ts) translates a `.tsp` file to TypeScript with the enabled [features](src/features.ts), with span mappings and language errors; [`src/translate.ts`](src/translate.ts) holds the rules of each feature. The translation is purely syntactic and keeps line numbers.

- For type checking, TypeScript starts [`src/+contentMapper.ts`](src/+contentMapper.ts) as a separate process, checks the translated code and maps its errors back to the `.tsp` source.
- For running, [`src/compile.ts`](src/compile.ts) adds a source map, and the [Bun](src/bun.ts) and [Vite](src/vite.ts) plugins hand the TypeScript to the runtime or bundler.

## Development

Requires [Bun](https://bun.sh), [Node](https://nodejs.org) 26, [Vite+](https://viteplus.dev) (`vp`) and [Just](https://just.systems).

```sh
just test                          # run the tests
just check                         # format, lint and type-check the sources and the example
just run examples/hello/main.tsp   # run an .tsp file with Bun
just tsc -p path/to/tsconfig.json  # type-check a project with .tsp files
```
