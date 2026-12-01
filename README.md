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

Status: early prototype. Effect functions, `gen` blocks, `!` and `throw` work with `tsc`; the rest of the language is designed but not implemented. See [design decisions](docs/decisions.md) for the full language and the reasons behind it.

## Quick start

ETS-Lang is a [TypeScript 7.1 content mapper](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-beta/). In a project that uses it, install `typescript@7.1.0-beta` and `effect`, make the `ets-lang` package resolvable (it is not published yet; the test fixtures link this checkout into `node_modules`), and register it in `tsconfig.json`:

```json
{
  "contentMappers": [{ "package": "ets-lang", "extensions": [".ets"] }],
  "include": ["src/**/*.ets"]
}
```

Then type-check with:

```sh
tsc --noEmit --runExternalCode
```

Errors are reported at their positions in `.ets` files. The content mapper runs on Node.

## The language

| Syntax                            | Meaning                                                          | Status      |
| --------------------------------- | ---------------------------------------------------------------- | ----------- |
| `effect function`, `effect () =>` | function that returns an `Effect`                                | implemented |
| `x!`                              | unwrap a value or propagate its error (`yield*`)                 | implemented |
| `throw x`                         | fail the effect with a typed error                               | implemented |
| `gen M { ... }`                   | inline `M.gen` block for `Effect`, `Option`, `Result` and others | implemented |
| `x?`, `x?!`                       | catch an exception as a `Result`; catch and propagate            | planned     |
| `error X { ... }`                 | declare a tagged error                                           | planned     |
| `catch (e: X)`                    | catch errors by tag                                              | planned     |
| `service`, `layer`                | declare services and their implementations                       | planned     |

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

TypeScript starts [`src/+contentMapper.ts`](src/+contentMapper.ts) as a separate process and sends it each `.ets` file. [`src/transform.ts`](src/transform.ts) translates the file to TypeScript with span mappings and reports language errors; TypeScript checks the result and maps its errors back to the `.ets` source. The translation is purely syntactic and uses no type information.

## Development

Requires [Bun](https://bun.sh), [Node](https://nodejs.org) 26, [Vite+](https://viteplus.dev) (`vp`) and [Just](https://just.systems).

```sh
just test                        # run the tests
just check                       # format, lint and type-check the sources
just tsc -p path/to/tsconfig.json  # type-check a project with .ets files
```
