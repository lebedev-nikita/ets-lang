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

Status: early prototype. Effect functions and blocks, `!`, `throw`, `catch`, and `error`, `service` and `layer` declarations type-check with `tsc` and run with Bun and Vite; the rest of the language is designed but not implemented. See [design decisions](docs/decisions.md) for the full language and the reasons behind it.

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

## The language

| Syntax                                                 | Meaning                                                | Status      |
| ------------------------------------------------------ | ------------------------------------------------------ | ----------- |
| `effect function`, `effect () =>`, `effect name() { }` | function or method that returns an `Effect`            | implemented |
| `effect { ... }`                                       | inline `Effect.gen` block                              | implemented |
| `x!`                                                   | unwrap a value or propagate its error (`yield*`)       | implemented |
| `throw x`                                              | fail the effect with a typed error                     | implemented |
| `gen(M) { ... }`                                       | inline `M.gen` block for `Option`, `Result` and others | implemented |
| `x?`, `x?!`                                            | catch an exception as a `Result`; catch and propagate  | planned     |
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
