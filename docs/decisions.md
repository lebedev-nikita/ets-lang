# Design decisions

Accepted decisions about ETS-Lang, with the reasons behind them. Status shows whether the translator implements a decision yet.

## Language

### 1. A separate language on top of TypeScript

ETS-Lang is its own language with the `.ets` extension. It compiles to TypeScript that uses Effect, but `.ets` does not have to stay compatible with TypeScript: unsafe TypeScript features can be removed and new syntax can reuse TypeScript tokens.

Status: implemented.

### 2. Effect 4 is the target

Generated code uses Effect 4 APIs: `Effect.gen`, `Context.Service`, `Result`, `Data.TaggedError`.

Status: implemented for effect functions.

### 3. `effect` marks effect functions

An effect function returns an `Effect` instead of running its body. It is declared with the `effect` marker, like `async`:

```ets
effect function getUser(id: number) { ... }
const greet = effect (id: number) => `Hello, ${getUser(id)!.name}`
```

The marker stays required even though `!` and `throw` could be detected in the body: without it, adding one `!` would silently change the function's return type, and the declaration would no longer show that the function returns an `Effect`.

`effect` is a contextual keyword: it is a marker only directly before a function declaration, a function expression or an arrow function on the same line, and an ordinary identifier elsewhere. As with `async`, a line break after `effect` ends the statement. Effect functions cannot be `async` or generators. A return type annotation describes the returned `Effect`, as `async function f(): Promise<T>` does.

Status: implemented for functions and arrow functions. Methods are not supported yet.

### 4. Effect channels are inferred from the body

| Channel            | Comes from                              |
| ------------------ | --------------------------------------- |
| `A` (success)      | `return`                                |
| `E` (error)        | `throw` and errors propagated with `!`  |
| `R` (requirements) | services and effects unwrapped with `!` |

Status: implemented.

### 5. `!` unwraps a value or propagates its error

`x!` returns the success value of `x` or propagates its failure to the caller, like `?` in Rust. It replaces `await` for effects and `yield*` in `Effect.gen`.

`!` is allowed only in the body of an effect function or a `gen` block, and belongs to the nearest one. In an ordinary function, including a function nested in an effect function, it is a compile error rather than a silent no-op.

`!` unwraps whatever the nearest generator accepts, with the same rules as `yield*` in Effect 4:

| Context                             | `!` accepts                                                |
| ----------------------------------- | ---------------------------------------------------------- |
| effect function, `gen Effect` block | effects, including services, `Config` and yieldable errors |
| `gen Option` block                  | `Option`                                                   |
| `gen Result` block                  | `Result`                                                   |

In an effect context, `Option` and `Result` are converted explicitly, as in Effect 4: `Effect.fromOption(x)!`, `Effect.fromResult(x)!`. The conversion point stays visible, which is where a domain error can be attached with `mapError`, `.ets` code behaves as Effect documentation describes, and errors stay readable.

Rejected: an `await` keyword for effects (one operator now covers effects, services and errors) and a postfix `!` that crashes on failure.

Rejected for now: converting `Option` and `Result` implicitly in effect contexts with an overloaded runtime helper, `yield* unwrap(M, x)`. It works with TypeScript 7.1 and Effect 4, but adds runtime code and turns type errors into "No overload matches this call". Effect 3 allowed `yield*` of `Option` and `Either` in `Effect.gen`; Effect 4 removed it on purpose ([effect-smol#2163](https://github.com/Effect-TS/effect-smol/pull/2163)) without a published rationale, and kept the removal when users asked for it back ([effect#8711](https://github.com/Effect-TS/effect/issues/8711)). Revisit if real `.ets` code fills up with `Effect.fromResult(...)!`; the helper needs no syntax changes.

Status: implemented.

### 6. No non-null assertion

TypeScript's `x!` non-null assertion is removed: it is not type-safe, which conflicts with Effect's approach, and `!` now means unwrap.

Status: implemented.

### 7. `?` catches exceptions as a value

`expr?` runs code that may throw and returns the outcome as a `Result`; `expr?!` catches and propagates the error. A promise-returning expression gives an `Effect` (via `Effect.tryPromise`) instead, so `?!` works for both.

```ets
const result = JSON.parse(raw)?   // Result<unknown, UnknownError>
const data = JSON.parse(raw)?!    // the parsed value; the error is propagated
const res = fetch(url)?!
```

A postfix `?` must directly follow its operand and be followed by `!`, `;`, `,`, `)`, `]`, `}` or a line break. `?.`, `??`, `?:` and the conditional operator keep their TypeScript meaning.

Rejected: Swift-style prefix `try`, `try?` and `try!`.

Status: planned. Open: naming the error type instead of the default unknown error.

### 8. `throw` fails the effect

Inside an effect function, `throw x` fails the effect with `x` as a typed error. Inside a `gen M` block, it fails with `M.fail(x)`. In ordinary functions `throw` keeps its TypeScript meaning.

Status: implemented.

### 9. Declared errors and catch by tag

```ets
error UserNotFound { userId: number }

try {
  const user = getUser(1)!
} catch (e: UserNotFound) {   // Effect.catchTag
} catch (e) {                 // Effect.catch
} finally {                   // Effect.ensuring
}
```

`error X { fields }` declares a tagged error class: `class X extends Data.TaggedError("X")<{ fields }> {}`. The fields are a type literal and become read-only properties; an error without fields is declared with `{}` and constructed with `new X()`. A `message` field becomes the error message.

Errors are tagged so that they can be caught by tag. Throwing plain objects such as `throw { type: "user not found" }` is not supported.

`error` is a contextual keyword: a declaration starts with `error Name {` with `error` and the name on the same line.

Status: `error` declarations are implemented; `try`/`catch` is planned. Open: `return`, `break` and `continue` inside `try` blocks.

### 10. Services are accessed with `!`

A service is accessed by unwrapping its tag: `const db = Database!`. A `service` keyword is used only to declare services, and `layer ... provides` to declare their implementations:

```ets
service Database {
  query(sql: string): Effect<Row | null, SqlError>
}

layer DatabaseLive provides Database {
  const config = Config!
  return { query: ... }
}
```

`service X { members }` declares a service class: `class X extends Context.Service<X, { members }>()("X") {}`. The members are a type literal; `X.of(...)` builds an implementation and `X!` accesses it. `service` is a contextual keyword, like `error`.

The service key is the service name. Effect identifies services by key, so two services with the same name in one program would share a key. Open: a syntax to set the key explicitly, for libraries that need a unique key such as `"my-package/Database"`.

Status: access and `service` declarations are implemented; `layer` declarations are planned. Open: layers that take parameters, such as a file path, as `layerFile(path)` in `examples/todo` does.

### 11. No enums

Enums are not part of the language. They are unrelated to effects, TypeScript itself is moving away from them, and the `.Up` shorthand from the original sketch would need type information to translate. Use literal unions, or tagged unions once pattern matching is designed.

### 12. No syntax for the rest of the Effect API

Concurrency, retries, timeouts, schedules, streams and fibers use the Effect API directly. New syntax is reserved for places where Effect code is verbose: generators, errors, services and catching.

### 13. `gen M { ... }` blocks

A `gen` block is an inline generator for any module `M` that has a `gen` function, such as `Effect`, `Option` and `Result`. It translates to `M.gen(function* () { ... })`:

```ets
const program = gen Effect {
  const user = getUser(1)!
  return user.name
}.pipe(Effect.timeout("1 second"))

const fullName = (u: User) => gen Option {
  return `${u.firstName!} ${u.lastName!}`
}

const port = gen Result {
  const n = parsePort(raw)!
  if (n < 1024) throw new ReservedPort({ port: n })   // Result.fail(...)
  return n
}
```

Inside a block, `return`, `!` and `throw` work as in an effect function, with explicit `return`. `throw x` becomes `M.fail(x)`, so `throw` in `gen Option` is a type error: `Option` has no error channel. `M` is an identifier or a dotted name; a module without `gen` is a type error reported at `gen`. `gen` is a contextual keyword and must be on the same line as `M`.

Functions for other modules are arrow functions that return a block, such as `(u) => gen Option { ... }`; `effect function` stays for effects, the most common case.

Rejected: a `do` block, which conflicts with `do…while` and the TC39 do-expressions proposal, where the last expression is the value; and an `effect { ... }` shorthand, to keep one block form.

Status: implemented.

## Implementation

### 14. ETS-Lang is a TypeScript 7.1 content mapper

The package is a [content mapper](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-beta/): TypeScript starts it as a separate process, sends it the text of each `.ets` file and receives TypeScript code with span mappings and diagnostics. TypeScript itself checks the code and maps errors back to the `.ets` source. A project enables it in `tsconfig.json`:

```json
"contentMappers": [{ "package": "ets-lang", "extensions": [".ets"] }]
```

and runs `tsc --runExternalCode`.

Rejected: Volar.js. It needs the TypeScript 6 compiler API (`typescript` below 7) and its own `tsc` wrapper and editor extension, while content mappers are built into TypeScript's command line and editor support.

Status: implemented for the command line. Editor support comes from TypeScript's VS Code integration, which runs content mappers once workspace trust and content mapper permissions are granted; not verified yet.

### 15. Translation is syntactic

The translator does not use type information. Where the meaning of a construct depends on types, the generated code calls helpers whose overloads let TypeScript infer the result. This keeps translation fast and lets the same output serve type checking and builds.

### 16. Effect functions compile to a wrapper around `Effect.gen`

```ts
function getUser(id: number) {
  return Effect.gen(function* () { ... });
}
```

Rejected: `const getUser = Effect.fn("getUser")(function* (...) { ... })`. Its automatic tracing span is useful, but it loses hoisting of function declarations, generic type parameters and overloads. Tracing can be added to the wrapper later.

Known limitation: `this` and `arguments` inside an effect function refer to the inner generator.

Open: effect functions appear as `<anonymous>` in Effect traces. Naming them, as `Effect.fn("name")` does, needs its own syntax.

### 17. Language errors are content mapper diagnostics

Errors that the translator detects, such as `!` outside an effect function, are returned as diagnostics of the content mapper. TypeScript reports them with the `ets` prefix, for example `error ets1001`. Like syntax errors, they stop type checking of the file until they are fixed.

### 18. TypeScript 7.1 API

The translator parses source with the asynchronous TypeScript 7.1 API (`typescript/async`), which runs the native compiler in a child process, and uses its scanner and AST helpers. The asynchronous API works under both Node and Bun; the synchronous one does not work under Bun. The protocol is implemented with the [`ts-content-mapper`](https://github.com/sxzz/ts-content-mapper) SDK, and the mapper process runs on Node.

TypeScript 7.1 is in beta and the content mapper API may still change, so `typescript` and `ts-content-mapper` are pinned to exact versions.

### 19. Running `.ets` with Bun and Vite plugins

TypeScript does not emit JavaScript for content-mapped files, by design of content mappers. `.ets` files run through plugins that use the same translator: a Bun plugin, registered with `--preload` or `bunfig.toml`, and a Vite plugin for the dev server, builds and Vitest. The plugins fail on language errors; type errors are left to `tsc`, as with TypeScript in Vite and Bun.

The translator never adds or removes line breaks before the end of the file, so stack traces show the right `.ets` line even without source maps. The plugins also produce source maps: Vite uses them for exact columns, while Bun ignores source maps returned by plugins, so columns on rewritten lines are approximate under Bun.

The TypeScript process that parses source is started on demand and stopped after a short idle period, so it does not keep a program alive.

Status: implemented. Open: the package runs from TypeScript sources, which Node does not strip under `node_modules`; publishing needs a build step for the content mapper and the Vite plugin.
