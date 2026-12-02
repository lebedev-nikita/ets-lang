# Design decisions

Accepted decisions about TS Plus, with the reasons behind them. Status shows whether the translator implements a decision yet.

## Language

### 1. TypeScript with optional syntax features

TS Plus is TypeScript extended with syntax features, which a project enables one by one (decision 22). Source files use the `.tsp` extension and compile to TypeScript; a `.tsp` file without enabled features is plain TypeScript. A feature does not have to stay compatible with TypeScript: while it is enabled, it can remove unsafe TypeScript features and give TypeScript tokens a new meaning, as `effect` does with `!`.

The language started as ETS-Lang, a language for Effect only; Effect syntax is now its first feature, `effect`, described by decisions 2 to 13.

Status: implemented.

## The `effect` feature

### 2. Effect 4 is the target

Generated code uses Effect 4 APIs: `Effect.gen`, `Context.Service`, `Result`, `Data.TaggedError`.

Status: implemented for effect functions.

### 3. `effect` marks effect functions and blocks

An effect function returns an `Effect` instead of running its body. It is declared with the `effect` marker, like `async`, in front of any function form; `effect { ... }` is an effect written inline:

```tsplus
effect function getUser(id: number) { ... }
const greet = effect (id: number) => `Hello, ${getUser(id)!.name}`
const store = { effect add(title: string) { ... } }     // methods, in objects and classes

const program = effect {
  const user = getUser(1)!
  return user.name
}.pipe(Effect.timeout("1 second"))
```

The marker stays required even though `!` and `throw` could be detected in the body: without it, adding one `!` would silently change the function's return type, and the declaration would no longer show that the function returns an `Effect`.

`effect` is a contextual keyword: it is a marker only directly before a function, an arrow function, a method or a block on the same line, and an ordinary identifier elsewhere. As with `async`, a line break after `effect` ends the statement. Effect functions cannot be `async` or generators. A return type annotation describes the returned `Effect`, as `async function f(): Promise<T>` does.

Arguments of `effect` are the arguments of `Effect.withSpan` (decision 13): `effect("users.getUser") function getUser(id) { ... }` traces calls in a span named `users.getUser`.

Status: implemented.

### 4. Effect channels are inferred from the body

| Channel            | Comes from                              |
| ------------------ | --------------------------------------- |
| `A` (success)      | `return`                                |
| `E` (error)        | `throw` and errors propagated with `!`  |
| `R` (requirements) | services and effects unwrapped with `!` |

Status: implemented.

### 5. `!` unwraps a value or propagates its error

`x!` returns the success value of `x` or propagates its failure to the caller, like `?` in Rust. It replaces `await` for effects and `yield*` in `Effect.gen`.

`!` is allowed only in the body of an effect function, an effect or `gen` block, or a generator function, and belongs to the nearest one. In an ordinary function, including a function nested in an effect function, it is a compile error rather than a silent no-op.

`!` unwraps whatever the nearest generator accepts, with the same rules as `yield*` in Effect 4:

| Context                       | `!` accepts                                                |
| ----------------------------- | ---------------------------------------------------------- |
| effect function, `effect { }` | effects, including services, `Config` and yieldable errors |
| `gen(Option) { }`             | `Option`                                                   |
| `gen(Result) { }`             | `Result`                                                   |
| `function* () { }`            | whatever the API that runs the generator accepts           |

In an effect context, `Option` and `Result` are converted explicitly, as in Effect 4: `Effect.fromOption(x)!`, `Effect.fromResult(x)!`. The conversion point stays visible, which is where a domain error can be attached with `mapError`, `.tsp` code behaves as Effect documentation describes, and errors stay readable.

Rejected: an `await` keyword for effects (one operator now covers effects, services and errors) and a postfix `!` that crashes on failure.

Rejected for now: converting `Option` and `Result` implicitly in effect contexts with an overloaded runtime helper, `yield* unwrap(M, x)`. It works with TypeScript 7.1 and Effect 4, but adds runtime code and turns type errors into "No overload matches this call". Effect 3 allowed `yield*` of `Option` and `Either` in `Effect.gen`; Effect 4 removed it on purpose ([effect-smol#2163](https://github.com/Effect-TS/effect-smol/pull/2163)) without a published rationale, and kept the removal when users asked for it back ([effect#8711](https://github.com/Effect-TS/effect/issues/8711)). Revisit if real `.tsp` code fills up with `Effect.fromResult(...)!`; the helper needs no syntax changes.

Status: implemented.

### 6. No non-null assertion

TypeScript's `x!` non-null assertion is removed: it is not type-safe, which conflicts with Effect's approach, and with `effect` enabled `!` means unwrap. It is an error in every `.tsp` file, with or without `effect` (decision 24).

Status: implemented.

### 7. `try` wraps code that throws

`try x` is an effect that runs `x` and turns an exception, or a rejected promise, into an `UnknownError` failure, like `Effect.try` and `Effect.tryPromise`. As with any effect, `!` runs it, and `catch` after the `!` handles the failure:

```tsplus
const data = try parse(text)!

const rows = try client.query(
  sql,
  params,
)! catch (e) {
  throw new QueryFailed({ cause: e.cause })
}

const pages = Effect.all([try fetch(a), try fetch(b)], { concurrency: 2 })!
```

- `try` is a prefix operator with the precedence of `await`, so it is visible at the start of a multi-line call. Without `!`, `try x` is a lazy effect that can run concurrently, be retried or be passed on; a `try` statement without `!` is an error, because its effect would never run.
- Synchronous code, promises and effects are wrapped the same way. A helper function added to each translated file that uses `try` picks the case at runtime, and its overloads give the types.
- `try {` keeps its TypeScript meaning: `try` is a reserved word, so `try` before anything but `{` is unambiguous.
- `!` cannot be used inside the operand of `try`, which runs in a thunk.
- `try x` is lazy, like every effect and every call of an effect function. Eager evaluation would break `Effect.retry` and `Effect.repeat`, which run the effect again; concurrency limits in `Effect.all`; and cancellation, since `Effect.tryPromise` passes an `AbortSignal` that interruption and `Effect.timeout` use. Each `!` runs the effect again, so a value that is needed twice is kept in a variable: `const v = try f()!`.

**Calls that may throw are errors without `try`.** In effect contexts, the translator reports calls of built-in functions that throw on invalid input, such as `JSON.parse`, `new URL`, `atob` and `structuredClone`, and direct calls of functions imported from packages other than `effect`, `@effect/*` and `.tsp` modules, including `node:` modules. An import whose functions never throw opts out with an import attribute, which the translator removes from the output:

```tsplus
import { chunk } from "lodash" with { throws: "never" }
```

This does not cover methods of objects that libraries return, such as `client.query(...)`, or functions passed on as values: the translator has no types. Open: a type-aware check that covers them, and that also reports effects that never run, such as a call of an effect function as a statement without `!`.

Rejected: wrapping calls of imported functions implicitly, which adds behaviour that is not visible in the code and still misses methods; postfix `x?` and `x?!`, which are easy to miss at the end of a long call and conflict with the conditional operator; a `try` that runs and unwraps by itself, which leaves no way to get the effect for `Effect.all` or `Effect.retry`; and turning every exception in effect functions into a typed error, which would mix bugs with expected errors and put `UnknownError` in every error channel.

Status: implemented.

### 8. `throw` fails the effect

Inside an effect function or `effect { }`, `throw x` fails the effect with `x` as a typed error. Inside `gen(M)`, it fails with `M.fail(x)`. In ordinary functions and plain generator functions, `throw` keeps its TypeScript meaning: the module of a plain generator is unknown, and iterators rely on `throw`. In an Effect generator, `return yield* new MyError()` fails with a yieldable error.

Status: implemented.

### 9. Declared errors and `catch` after `!`

```tsplus
error UserNotFound { id: number }

const user = getUser(id)! catch (e: UserNotFound) {
  return guest
} catch (e: Timeout | Unavailable) {
  return cached(id)!
} catch (e) {
  throw new LoadFailed({ id, cause: e })
}
```

`error X { fields }` declares a tagged error class: `class X extends Data.TaggedError("X")<{ fields }> {}`. The fields are a type literal and become read-only properties; an error without fields is declared with `{}` and constructed with `new X()`. A `message` field becomes the error message. `error` is a contextual keyword: a declaration starts with `error Name {` with `error` and the name on the same line. Arguments replace the tag: `error("legacy/NotFound") NotFound { ... }`.

`catch` follows `!` and handles the failure that `!` would otherwise propagate:

- A handler block works as `effect { }`: `return` gives the value of the whole expression, `!` unwraps, and `throw` fails with another error or rethrows. `return` in a handler does not leave the enclosing function, as in every block of the language.
- Clauses are alternatives, as with `try`: an error thrown by a handler is not caught by later clauses. `catch (e)` and `catch { }` catch the remaining errors and must come last.
- Errors match by class with `instanceof`, so `catch (e: A | B)` catches both, aliased imports work, and so do Effect's own error classes such as `Schema.SchemaError`. Caught errors leave the error channel and other errors propagate; catching an error that cannot occur is a type error.
- `catch` works in effect functions, effect blocks and layers.

`x! catch (e: A) { ... }` translates to `(yield* x.pipe(Effect.catchIf((error): error is A => error instanceof A, (e) => Effect.gen(...), orElse)))`; `Effect.catchIf` removes the caught type from the error channel.

Rejected: a `try { } catch { }` statement, where `return`, `break` and `continue` inside the `try` block would have to cross a generator boundary; matching by `_tag` strings, which breaks with aliased imports and only covers tagged errors; a `catch (e) => value` shorthand, until block handlers prove verbose; and `finally`, since resources are released with `Effect.acquireRelease` and `using` (planned), and `Effect.ensuring` runs code in any case.

Errors are tagged and typed: throwing plain objects such as `throw { type: "user not found" }` is not supported.

Status: implemented.

### 10. Services and layers

A service is accessed by unwrapping its tag: `const db = Database!`. `service` declares a service and `layer` an implementation:

```tsplus
export service("my-package/Database") Database {
  query(sql: string): Effect.Effect<Row | null, SqlError>
}

export layer(Database) DatabaseLive {
  const config = Config!
  return {
    effect query(sql) { ... },      // sql: string comes from the service
  }
}

export layer(TodoStore) TodoStoreFile(path: string) { ... }
```

`service X { members }` declares `class X extends Context.Service<X, { members }>()("X") {}`. The members are a type literal; `X.of(...)` builds an implementation and `X!` accesses it. The service key is the service name unless arguments set it, as `"my-package/Database"` above: Effect identifies services by key, so libraries need keys that do not collide.

`layer(S) Name { body }` declares a constant `Layer.effect(S, Effect.gen(function* () { body }))`, and `layer(S) Name(params) { body }` a function with these parameters that returns such a layer. The body works as in `effect { }`: the returned object is checked against the service, which also gives types to the parameters of its methods; errors and requirements of the layer are inferred; resources acquired with `Effect.acquireRelease` are released with the layer. A layer function builds a new layer on every call, as functions returning layers do in Effect.

Rejected: `layer Name provides S`, which needs a keyword for each parameter; layers inside `service { }`, which would mix the service type with an implementation; and a block after a call, `Layer.effect(S) { ... }`, which assumes that APIs take the block as their last argument.

Status: implemented.

### 11. No enums

Enums are not part of the language. They are unrelated to effects, TypeScript itself is moving away from them, and the `.Up` shorthand from the original sketch would need type information to translate. Use literal unions, or tagged unions once pattern matching is designed.

### 12. No syntax for the rest of the Effect API

Concurrency, retries, timeouts, schedules, streams and fibers use the Effect API directly. New syntax is reserved for places where Effect code is verbose: generators, errors, services, layers and catching errors.

### 13. Contextual keywords take arguments

Every keyword stands for an Effect API, and its arguments are the arguments of that API, written in parentheses after the keyword. Declarations have the form `keyword(args) Name(params) { body }`, where both lists are optional where the API allows:

| Code                              | Arguments go to                            |
| --------------------------------- | ------------------------------------------ |
| `effect("span", options) ...`     | `Effect.withSpan("span", options)`         |
| `gen(Option) { ... }`             | the module whose `gen` and `fail` are used |
| `service("key") Name { ... }`     | `Context.Service<...>()("key")`            |
| `error("tag") Name { ... }`       | `Data.TaggedError("tag")`                  |
| `layer(Service) Name(params) { }` | `Layer.effect(Service, ...)`               |

Positional arguments and an object of named options follow JavaScript and Effect conventions, nothing new has to be learned, and the arguments are copied into the generated call, so TypeScript checks them against the API and reports mistakes at their `.tsp` positions. A new option of an API needs no syntax change.

`gen(M)` works before blocks and functions like `effect`: `gen(Option) { ... }` becomes `Option.gen(function* () { ... })`, and `throw` in it becomes `M.fail(x)`, so `throw` in `gen(Option)` is a type error: `Option` has no error channel. A module without `gen` is a type error reported at `gen`.

```tsplus
const fullName = (u: User) => gen(Option) { return `${u.firstName!} ${u.lastName!}` }
const port = gen(Result) {
  const n = parsePort(raw)!
  if (n < 1024) throw new ReservedPort({ port: n })   // Result.fail(...)
  return n
}
```

APIs that take a generator in another position use a plain `function*`, in which `!` works: `Effect.fn("users.getUser")(function* (id: number) { ... }, Effect.catchTag(...))`. No construct assumes the position of an argument; only `gen(M)` assumes that `M.gen` takes the generator as its only argument, as Effect, Option and Result do.

All keywords are contextual: a keyword is a marker only when the code after it parses as the construct it marks, and a method or variable named `effect`, `gen`, `error`, `service` or `layer` keeps working.

Rejected: a keyword for each parameter, such as `provides` and `key`; decorators such as `@key("...")`, whose names would have to be learned and whose arguments TypeScript would not check against the Effect API; a block after a call, as in Swift, which assumes that the block is the last argument and cannot tell a generator from an effect without types; a `do` block, which conflicts with `do…while` and the TC39 do-expressions proposal; and the earlier `gen M { }` form without parentheses.

Status: implemented.

## Implementation

### 14. TS Plus is a TypeScript 7.1 content mapper

The package is a [content mapper](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-beta/): TypeScript starts it as a separate process, sends it the text of each `.tsp` file and receives TypeScript code with span mappings and diagnostics. TypeScript itself checks the code and maps errors back to the `.tsp` source. A project enables it in `tsconfig.json`, with the features it uses (decision 22):

```json
"contentMappers": [
  { "package": "tsplus", "extensions": [".tsp"], "options": { "features": ["effect"] } }
]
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

Tracing is opt-in, as with `Effect.fn` and `Effect.fnUntraced`: `effect("name") function f() { ... }` adds `Effect.withSpan("name")` to the returned effect (decision 13), and functions without a name appear as `<anonymous>` in traces.

### 17. Language errors are content mapper diagnostics

Errors that the translator detects, such as `!` outside an effect function, are returned as diagnostics of the content mapper. TypeScript reports them with the `tsplus` prefix, for example `error tsplus1001`. Like syntax errors, they stop type checking of the file until they are fixed.

### 18. TypeScript 7.1 API

The translator parses source with the asynchronous TypeScript 7.1 API (`typescript/async`), which runs the native compiler in a child process, and uses its scanner and AST helpers. The asynchronous API works under both Node and Bun; the synchronous one does not work under Bun. The protocol is implemented with the [`ts-content-mapper`](https://github.com/sxzz/ts-content-mapper) SDK, and the mapper process runs on Node.

TypeScript 7.1 is in beta and the content mapper API may still change, so `typescript` and `ts-content-mapper` are pinned to exact versions.

### 19. Running `.tsp` with Bun and Vite plugins

TypeScript does not emit JavaScript for content-mapped files, by design of content mappers. `.tsp` files run through plugins that use the same translator: a Bun plugin, registered with `--preload` or `bunfig.toml`, and a Vite plugin for the dev server, builds and Vitest. The plugins fail on language errors; type errors are left to `tsc`, as with TypeScript in Vite and Bun.

The translator never adds or removes line breaks before the end of the file, so stack traces show the right `.tsp` line even without source maps. The plugins also produce source maps: Vite uses them for exact columns, while Bun ignores source maps returned by plugins, so columns on rewritten lines are approximate under Bun.

The TypeScript process that parses source is started on demand and stopped after a short idle period, so it does not keep a program alive.

Status: implemented. Open: the package runs from TypeScript sources, which Node does not strip under `node_modules`; publishing needs a build step for the content mapper, the Vite plugin and `tsplus-fmt`.

### 20. Editor support through the TypeScript language server

Editors get language features for `.tsp` from the TypeScript 7.1 language server, `tsc --lsp --stdio`, started from the project's `node_modules`. The server runs content mappers when the client passes `runExternalCode: true` in its initialization options; hovers, completions, go to definition, rename and diagnostics then map to `.tsp` positions, including language errors from the translator. The editor extensions in `editors/` start the server and contribute highlighting:

- Zed: an extension with [tree-sitter-tsplus](../editors/tree-sitter-tsplus), a grammar that extends tree-sitter-typescript with TS Plus syntax. Its keywords stay contextual, and its generated parser is committed so that Zed can build the grammar from the repository.
- VS Code: an extension with a TextMate grammar that includes the TypeScript grammar and injects rules for TS Plus constructs. The rules hand bodies to TypeScript rules (statements, parameters, interface bodies), because the TypeScript grammar alone reads `effect { ... }` as an object literal and `x! catch (e) { ... }` as a call. Postfix `!` is left to the TypeScript grammar: consuming it in an injection breaks its tracking of calls. Tests tokenize `.tsp` files with the TypeScript grammar the way VS Code does. The extension runs only in trusted workspaces.

Rejected: an TS Plus language server, which would duplicate what the TypeScript server does with content mappers; and highlighting `.tsp` with the TypeScript tree-sitter grammar, which turns a declaration such as `error X { ... }` into parse errors that spoil highlighting of the rest of the file.

The TypeScript formatter is turned off for `.tsp`: it formats the translated code, where the body of an effect function is nested one level deeper inside `Effect.gen`, so its indentation would be wrong. `.tsp` files are formatted by `tsplus-fmt` instead; see decision 21.

The server also registers every feature dynamically for mapped extensions (`**/*.tsp`) when the client supports dynamic registration. The VS Code client would then use both the static and the dynamic registrations and show each hover twice, so it declares no dynamic registration for document features.

A content mapper in a tsconfig applies only to the files of its project. Files outside any tsconfig belong to inferred projects, which use the content mappers that the client registers with `custom/setContentMapperContributions`; without it, such files get no hovers or diagnostics at all. The VS Code extension sends the request with the manifest of the workspace's tsplus package. Zed extensions cannot send requests, so the Zed extension starts `tsplus-lsp`, a command of the package that runs `tsc --lsp --stdio`, forwards messages in both directions and sends the request after the client's `initialized` notification. Other editors can start `tsplus-lsp` the same way.

Status: implemented, tested through the language server protocol and tried in Zed and VS Code: highlighting, hovers, go to definition into other `.tsp` files and diagnostics work in both.

### 21. Formatting with oxfmt

`tsplus-fmt` formats `.tsp` files with oxfmt, the formatter of Vite+, so that `.tsp` and `.ts` files of a project share one style and one configuration: options come from `.oxfmtrc.json` or the `fmt` section of the Vite+ config.

oxfmt has no plugins, and formats only languages it knows. `tsplus-fmt` therefore encodes TS Plus constructs as TypeScript that oxfmt lays out the same way, formats it, and decodes the result:

| TS Plus                         | Encoded as                           |
| ------------------------------- | ------------------------------------ |
| `effect function f()`           | `function ɵ0ɵɵɵɵf()`                 |
| `effect m()` in a class         | `ɵ0ɵɵɵɵm()`                          |
| `effect (x) => ...`             | `(ɵ0ɵɵ, x) => ...`                   |
| `effect { ... }`                | `((ɵ0) => { ... })`                  |
| `x! catch (e: T) { ... }`       | `x!((ɵ0, e: T) => { ... })`          |
| `error Name { ... }`            | `type ɵ0Name = { ... }`              |
| `layer(S) Name(params) { ... }` | `function ɵ0ɵɵɵName(params) { ... }` |
| `try x`                         | `void x`                             |

An encoded identifier is a character that the source does not contain, followed by the index of the construct; padding makes it as wide as the original syntax, so lines wrap as they would with it. Arrow functions and blocks get an extra first parameter rather than a wrapping call, because oxfmt hugs an arrow function passed as the last argument but not a call. `void` expressions from `try` are told apart from real ones by their order, which formatting preserves. Constructs are found with the translator's parser, so formatting agrees with translation about what is TS Plus syntax. Marker arguments, such as `"span"` in `effect("span")`, are kept as written.

Editors run `tsplus-fmt` on the document: the VS Code extension through the formatting request of its language client, and Zed as an external formatter set in project settings, because Zed extensions cannot set formatters.

Rejected: Prettier with a plugin, which would format `.tsp` files in another style and with another configuration than the rest of a Vite+ project; and formatting through the TypeScript language server, which formats the translated code.

Status: implemented, tested and tried in Zed and VS Code.

## Features

### 22. Features are enabled in tsconfig.json

A project lists its features in the options of the TS Plus entry in `contentMappers`:

```json
"contentMappers": [
  { "package": "tsplus", "extensions": [".tsp"], "options": { "features": ["effect"] } }
]
```

TypeScript passes these options to the content mapper for each project, and reports problems with them, such as an unknown feature, at their position in `tsconfig.json`. Nothing is enabled by default, so the meaning of a file follows from its project's configuration, and adding a feature to the language never changes existing code. `.tsp` files outside any tsconfig have no enabled features.

Tools that run outside TypeScript, the Bun and Vite plugins and `tsplus-fmt`, read the same options from the nearest `tsconfig.json` whose `contentMappers` handle `.tsp`. They do not follow `extends`.

Rejected: a separate configuration file, which would split a project's settings in two and which TypeScript would not validate; enabling all features by default, under which a new feature could break code where its keyword is an ordinary identifier.

Status: implemented.

### 23. Features are independent and do not conflict

Each feature can be enabled with or without any other. To keep combinations working:

- Two features never claim the same syntax. A new feature's syntax is invalid TypeScript, a contextual keyword in a position where TypeScript gives it no meaning (as `effect` before `function`), or TypeScript syntax that the feature takes over explicitly; such a takeover is part of the feature's decision, as decision 6 is for `effect`, and the syntax is reserved in every `.tsp` file (decision 24).
- A feature's syntax works inside another feature's constructs, for example `defer` in an effect function, and the combination is specified in the later feature's decision.
- Tests translate and type-check code with each feature alone and with the features combined.

The translator and the formatter apply only the enabled features. Editor grammars cannot read tsconfig, so they highlight the syntax of every feature; keywords stay contextual, so code where they are ordinary identifiers is highlighted as TypeScript.

Status: implemented for `effect` and `defer`. One translator parses the source once and applies the rules of the enabled features; markers of disabled features are not recognized. Tests cover each feature alone and both together.

### 24. Syntax that features take over is reserved

TypeScript syntax that a feature gives a new meaning is an error in every `.tsp` file, whether the feature is enabled or not. Otherwise enabling a feature would silently change what existing code means, and code would read differently from project to project. Reserved now:

- the non-null assertion `x!`, which `effect` turns into unwrapping (decision 6);
- the name `_`, which `_` lambdas use. A property named `_` after `.` stays allowed. Unused parameters get names such as `_index` instead.

Syntax that is invalid TypeScript, such as `defer x` or `mut` before a parameter, needs no reservation.

Status: implemented.

### 25. `defer` runs code on exit from its block

The `defer` feature adds a statement that runs code when the enclosing block exits, normally or by an exception:

```tsplus
function abc() {
  defer console.log("world");
  defer {
    console.log("hello");
  }
}
```

- `defer` is followed by an expression statement or a block. Several `defer`s in a block run in reverse order, so `abc` prints `hello`, then `world`.
- It runs on exit from its block, as in Swift and Zig, rather than from its function, as in Go: a `defer` in a loop body runs at the end of each iteration, and TypeScript's `using` declarations also end with their block. Go ties `defer` to functions because of `panic`/`recover` and named results, which TypeScript does not have; a conditional cleanup is written as `defer { if (file) file.close() }`.
- `defer` must be a statement directly in a block, not at the top level of a module and not as the body of `if` or a loop. Deferred code cannot leave with `return`, `break` or `continue`, as in Swift and Zig.
- `defer x` is invalid TypeScript, so a variable named `defer` keeps working; `defer (x)` and `defer(x)` are calls. `defer` is recognized only at the start of a statement and before code on the same line.

Outside effect functions, `defer x` becomes `using __tsp_defer0 = __tsp_defer(() => { x })`, and `defer` with `await` in an async function becomes `await using`. The runtime then provides the order, the scope and the errors: when both the block and the deferred code throw, the error is a `SuppressedError` that keeps both, unlike `finally`, which loses the first.

In `Effect.gen`, `finally` and `using` run only when the generator returns: Effect 4 does not resume the generator after a failure or an interruption. In an effect function, effect block or layer, the rest of a block from its first `defer` therefore runs in `Effect.scoped(Effect.gen(...))`, and each `defer x` becomes `yield* Effect.addFinalizer(() => Effect.gen(function* () { x }))`, which runs on success, failure and interruption. Deferred code there can unwrap effects with `!`, but cannot fail with a typed error, since finalizers cannot fail. In a block that is not a function body, `return` returns from the nested effect and the result is passed on, and `break` and `continue` cannot leave such a block. `defer` is a language error in `gen(M)` blocks, whose generators are abandoned in the same way.

`tsplus-fmt` formats `defer x` as a labeled statement whose label is as wide as `defer`.

Status: implemented.

## Candidate features

Proposals that need design before they become decisions.

### `_` lambdas

`users.find(_.id == id)` means `users.find((x) => x.id == id)`, as in Scala. The result is an ordinary arrow function, so TypeScript infers its parameter from context. `_` is reserved in all `.tsp` files (decision 24), so it never means a variable. Open questions: where the lambda ends (the nearest enclosing argument, or the nearest expression that is not a member access or an operator), and whether several `_` are one parameter or several.

### Immutable parameters

Parameters are immutable unless marked `mut`, as in Rust and V: a parameter without `mut` cannot be reassigned, and its value is deeply read-only, so neither `user.name = ...` nor `user.address.city = ...` compiles. Reassignment is a language error that the translator finds syntactically; read-only values come from a deeply read-only type around the parameter's declared type. `mut` before a parameter is invalid TypeScript, so it conflicts with nothing:

```tsplus
function rename(mut user: User, name: string) {
  user.name = name;
}
```

Open questions: parameters without a type annotation, whose type TypeScript infers from context and the translator cannot wrap; how deeply read-only types treat classes, `Map`, `Set` and functions; and whether passing a read-only value where a mutable one is expected, which TypeScript allows for nested properties, should be an error.
