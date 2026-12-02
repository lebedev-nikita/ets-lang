import { API } from "typescript/async";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { LanguageError } from "../src/translate.ts";
import type { Feature } from "../src/features.ts";
import { createTransformer } from "../src/transform.ts";

const api = new API();
afterAll(() => api.close());
const translate = createTransformer(api);
/** Translates with the `effect` feature, which these tests cover. */
const transform = (source: string, features: ReadonlySet<Feature> = new Set(["effect"])) =>
  translate(source, features);

const IMPORT = '\nimport { Effect as __tsp_Effect } from "effect";\n';

const code = async (source: string) => (await transform(source)).text;
const errorCodes = async (source: string) =>
  (await transform(source)).diagnostics?.map((d) => d.code);

describe("effect functions", () => {
  test("wraps a block body in Effect.gen", async () => {
    expect(await code("export effect function f(a: number) {\n  return a;\n}")).toBe(
      "export function f(a: number) { return __tsp_Effect.gen(function* () {\n  return a;\n}); }" +
        IMPORT,
    );
  });

  test("wraps an expression body of an arrow function", async () => {
    expect(await code("const f = effect (a: number) => a;")).toBe(
      "const f = (a: number) => __tsp_Effect.gen(function* () { return a });" + IMPORT,
    );
  });

  test("supports function expressions and parameter names without parentheses", async () => {
    expect(await code("const f = effect function () {}, g = effect x => x;")).toBe(
      "const f = function () { return __tsp_Effect.gen(function* () {}); }, " +
        "g = x => __tsp_Effect.gen(function* () { return x });" +
        IMPORT,
    );
  });

  test("keeps `effect` when it is an ordinary identifier", async () => {
    const source = "const effect = (x: number) => x;\neffect(1);\neffect\nfoo();\n";
    expect(await code(source)).toBe(source);
  });

  test("ignores `effect function` inside strings, templates and regular expressions", async () => {
    const source =
      'const a = "effect function";\n' +
      "const b = `${1}effect function${`${2}`}`;\n" +
      "const c = /effect function/;\n";
    expect(await code(source)).toBe(source);
  });

  test("finds markers after template literals and regular expressions", async () => {
    expect(await code("const a = `${{}}`, r = /}/;\neffect function f() {}")).toBe(
      "const a = `${{}}`, r = /}/;\nfunction f() { return __tsp_Effect.gen(function* () {}); }" +
        IMPORT,
    );
  });

  test("cannot be async or a generator", async () => {
    expect(await errorCodes("effect async function f() {}")).toEqual([
      LanguageError.AsyncEffectFunction.code,
    ]);
    expect(await errorCodes("effect function* f() {}")).toEqual([
      LanguageError.GeneratorEffectFunction.code,
    ]);
  });
});

describe("`!`", () => {
  test("unwraps with yield*", async () => {
    expect(await code("effect function f() { return g()!.name; }")).toBe(
      "function f() { return __tsp_Effect.gen(function* () { return (yield* g()).name; }); }" +
        IMPORT,
    );
  });

  test("unwraps nested operands inside out", async () => {
    expect(await code("effect function f() { return g(h()!)!; }")).toBe(
      "function f() { return __tsp_Effect.gen(function* () { return (yield* g((yield* h()))); }); }" +
        IMPORT,
    );
  });

  test("is an error outside effect functions", async () => {
    const result = await transform("function f() { return g()!; }");
    expect(result.text).toBe("function f() { return g(); }");
    expect(result.diagnostics).toEqual([
      { ...LanguageError.UnwrapOutsideGenerator, start: 25, length: 1 },
    ]);
  });

  test("is an error in nested functions, classes and parameter defaults", async () => {
    const source =
      "effect function f(a = g()!) {\n" +
      "  const h = () => g()!;\n" +
      "  class C { x = g()!; }\n" +
      "}";
    expect(await errorCodes(source)).toEqual(
      Array(3).fill(LanguageError.UnwrapOutsideGenerator.code),
    );
  });
});

describe("blocks", () => {
  test("effect { } is an Effect.gen block", async () => {
    expect(await code("const p = effect {\n  return a()!;\n};")).toBe(
      "const p = __tsp_Effect.gen(function* () {\n  return (yield* a());\n});" + IMPORT,
    );
  });

  test("gen(M) { } is an M.gen block", async () => {
    expect(await code("const o = gen(Option) {\n  return x! + 1;\n};")).toBe(
      "const o = Option.gen(function* () {\n  return (yield* x) + 1;\n});",
    );
  });

  test("gen accepts any module expression", async () => {
    expect(await code("const a = gen(My.Module) { return 1 };")).toBe(
      "const a = My.Module.gen(function* () { return 1 });",
    );
  });

  test("allow member access after the block", async () => {
    expect(await code("const p = effect { return 1 }.pipe(f);\nconst q = 2;")).toBe(
      "const p = __tsp_Effect.gen(function* () { return 1 }).pipe(f);\nconst q = 2;" + IMPORT,
    );
  });

  test("effect(args) { } adds a span", async () => {
    expect(await code('const p = effect("load") { return 1 };')).toBe(
      'const p = __tsp_Effect.gen(function* () { return 1 }).pipe(__tsp_Effect.withSpan("load"));' +
        IMPORT,
    );
  });

  test("fail with M.fail on throw", async () => {
    expect(await code("const r = gen(Result) { throw e; };")).toBe(
      "const r = Result.gen(function* () { return yield* Result.fail(e); });",
    );
  });

  test("own the `!` and `throw` inside them", async () => {
    expect(
      await code("effect function f() { const o = gen(Option) { return a! }; throw e; }"),
    ).toBe(
      "function f() { return __tsp_Effect.gen(function* () { " +
        "const o = Option.gen(function* () { return (yield* a) }); " +
        "return yield* __tsp_Effect.fail(e); }); }" +
        IMPORT,
    );
  });

  test("keep `effect` and `gen` when they are ordinary code", async () => {
    const source =
      "const gen = 1;\ngen\nfoo\n{ }\neffect\nfunction f() {}\n" +
      "class K { effect(x) { return x } gen(y) { return y } }\n" +
      "const o = { effect(x) { return x } };\nconst y = effect(1);\n";
    expect(await code(source)).toBe(source);
  });

  test("map the module name, `gen` and `throw` back to the source", async () => {
    const source = "const r = gen(Result) { throw e; };";
    const { text, mappings = [] } = await transform(source);
    const mapped = mappings.map(([virtualStart, virtualLength, originalStart, originalLength]) => [
      text.slice(virtualStart, virtualStart + virtualLength),
      source.slice(originalStart, originalStart + originalLength),
    ]);
    expect(mapped).toContainEqual(["Result", "Result"]);
    expect(mapped).toContainEqual(["gen", "gen"]);
    expect(mapped).toContainEqual(["fail", "throw"]);
  });
});

describe("function markers", () => {
  test("effect before a method", async () => {
    expect(await code("const s = { effect add(t) { return save(t)!; } };")).toBe(
      "const s = { add(t) { return __tsp_Effect.gen(function* () { return (yield* save(t)); }); } };" +
        IMPORT,
    );
  });

  test("effect(args) before a function adds a span", async () => {
    expect(await code('effect("users.get") function get(id) { return find(id)!; }')).toBe(
      "function get(id) { return __tsp_Effect.gen(function* () { return (yield* find(id)); })" +
        '.pipe(__tsp_Effect.withSpan("users.get")); }' +
        IMPORT,
    );
  });

  test("gen(M) before a function", async () => {
    expect(await code("const f = gen(Option) (a: number) => a;")).toBe(
      "const f = (a: number) => Option.gen(function* () { return a });",
    );
  });

  test("`!` works in plain generator functions, where `throw` stays", async () => {
    expect(await code('const f = Effect.fn("f")(function* () { const d = Db!; throw e; });')).toBe(
      'const f = Effect.fn("f")(function* () { const d = (yield* Db); throw e; });',
    );
  });
});

describe("catch", () => {
  test("handles errors of the unwrapped effect", async () => {
    expect(await code("effect function f() { return a()! catch (e: A) { return 1 } }")).toBe(
      "function f() { return __tsp_Effect.gen(function* () { return (yield* a().pipe( " +
        "__tsp_Effect.catchIf((__tsp_error): __tsp_error is A => __tsp_error instanceof A, " +
        "(e) => __tsp_Effect.gen(function* () { return 1 })))) }); }" +
        IMPORT,
    );
  });

  test("checks every member of a union", async () => {
    expect(await code("const p = effect { return a()! catch (e: A | B) { return 1 } };")).toContain(
      "__tsp_error instanceof A || __tsp_error instanceof B",
    );
  });

  test("chains typed clauses as alternatives", async () => {
    const result = await code(
      "const p = effect { return a()! catch (e: A) { return 1 } catch (e: B) { return 2 } };",
    );
    expect(result).toContain(
      "(__tsp_rest) => __tsp_Effect.fail(__tsp_rest).pipe( __tsp_Effect.catchIf(",
    );
  });

  test("a clause without a type catches the rest", async () => {
    expect(await code("const p = effect { return a()! catch { return 0 } };")).toBe(
      "const p = __tsp_Effect.gen(function* () { return (yield* a().pipe( " +
        "__tsp_Effect.catch((__tsp_error) => __tsp_Effect.gen(function* () { return 0 })))) });" +
        IMPORT,
    );
  });

  test("keeps line numbers", async () => {
    const source =
      "const p = effect {\n  return a()!\n    catch (e: A)\n    {\n      return 1;\n    }\n};";
    expect((await code(source)).split("\n").length).toBe(source.split("\n").length + 2);
  });

  test("is an error outside effect contexts", async () => {
    expect(await errorCodes("function f() { return a()! catch (e) { return 1 } }")).toEqual([
      LanguageError.CatchOutsideEffect.code,
    ]);
  });

  test("reports clauses after a clause without a type", async () => {
    expect(
      await errorCodes(
        "const p = effect { return a()! catch (e) { return 1 } catch (e: A) { return 2 } };",
      ),
    ).toEqual([LanguageError.UnreachableCatch.code]);
  });

  test("leaves try/catch alone", async () => {
    const source = "try { x() } catch (e) { y() }";
    expect(await code(source)).toBe(source);
  });
});

describe("try", () => {
  const HELPER = "function __tsp_try<A, E, R>";

  test("try x is a lazy effect", async () => {
    const result = await code("const e = try parse(text);");
    expect(result.startsWith("const e = __tsp_try(() => parse(text));")).toBe(true);
    expect(result).toContain(HELPER);
  });

  test("try x! runs it and unwraps the value", async () => {
    expect(await code("const p = effect { return try parse(text)!; };")).toMatch(
      /^const p = __tsp_Effect\.gen\(function\* \(\) \{ return \(yield\* __tsp_try\(\(\) => parse\(text\)\)\); \}\);/,
    );
  });

  test("catch follows try x!", async () => {
    expect(
      await code("const p = effect { return try parse(t)! catch (e) { return 0 }; };"),
    ).toContain(
      "(yield* __tsp_try(() => parse(t)).pipe( __tsp_Effect.catch((e) => __tsp_Effect.gen(function* () { return 0 }))))",
    );
  });

  test("reports try without ! as a statement and catch without !", async () => {
    expect(await errorCodes("const p = effect { try write(x); };")).toEqual([
      LanguageError.UnusedTry.code,
    ]);
    expect(
      await errorCodes("const p = effect { return try read() catch (e) { return 1 }; };"),
    ).toEqual([LanguageError.CatchWithoutUnwrap.code]);
  });

  test("leaves try statements alone", async () => {
    const source = "try { a() } catch (e) { b() } finally { c() }";
    expect(await code(source)).toBe(source);
  });
});

describe("calls that may throw", () => {
  test("are reported in effect contexts unless wrapped in try", async () => {
    const source =
      'import { parse } from "yaml";\nimport * as Y from "yaml";\n' +
      "const p = effect { return [parse(t), Y.parse(t), JSON.parse(t), new URL(t), try parse(t)!]; };";
    const { diagnostics = [] } = await transform(source);
    expect(diagnostics.map((d) => d.messageText.split(" ")[0])).toEqual([
      "`parse`",
      "`Y.parse`",
      "`JSON.parse`",
      "`new",
    ]);
  });

  test("are not reported outside effect contexts", async () => {
    expect(
      await errorCodes('import { parse } from "yaml";\nfunction f(t: string) { return parse(t); }'),
    ).toEqual([]);
  });

  test("skip effect, local and type-only imports", async () => {
    const source =
      'import { Schema } from "effect";\nimport { load } from "./load.ts";\nimport type { Doc } from "yaml";\n' +
      "const p = effect { return [Schema.decodeUnknownSync(s)(x), load()]; };";
    expect(await errorCodes(source)).toEqual([]);
  });

  test('can be turned off for an import with { throws: "never" }, which is removed', async () => {
    const source =
      'import { chunk } from "lodash" with { throws: "never" };\nconst p = effect { return chunk(a, 2); };';
    const result = await transform(source);
    expect(result.diagnostics).toEqual([]);
    expect(result.text.startsWith('import { chunk } from "lodash";\n')).toBe(true);
  });
});

describe("layers", () => {
  test("without parameters are constants", async () => {
    expect(await code("export layer(Store) StoreLive {\n  return { n: 1 };\n}")).toBe(
      "export const StoreLive = __tsp_Layer.effect(Store, __tsp_Effect.gen(function* ()  {\n  return { n: 1 };\n}));" +
        '\nimport { Layer as __tsp_Layer, Effect as __tsp_Effect } from "effect";\n',
    );
  });

  test("with parameters are functions", async () => {
    expect(
      await code("layer(Store) StoreFile(path: string) { return { path: read(path)! }; }"),
    ).toBe(
      "function StoreFile(path: string) { return __tsp_Layer.effect(Store, __tsp_Effect.gen(function* () " +
        "{ return { path: (yield* read(path)) }; })); }" +
        '\nimport { Layer as __tsp_Layer, Effect as __tsp_Effect } from "effect";\n',
    );
  });
});

describe("declarations", () => {
  test("error declares a tagged error class", async () => {
    expect(await code("export error NotFound { id: number }")).toBe(
      'export class NotFound extends __tsp_Data.TaggedError("NotFound")< { id: number }> {}' +
        '\nimport { Data as __tsp_Data } from "effect";\n',
    );
  });

  test("service declares a service class", async () => {
    expect(await code("service Users {\n  find(id: number): Effect.Effect<User>;\n}")).toBe(
      'class Users extends __tsp_Context.Service<Users,  {\n  find(id: number): Effect.Effect<User>;\n}>()("Users") {}' +
        '\nimport { Context as __tsp_Context } from "effect";\n',
    );
  });

  test("keep line breaks before the body", async () => {
    const result = await code("service Users\n{\n}\nerror E\n{}\n");
    expect(result.split("\n").slice(0, 5)).toEqual([
      "class Users extends __tsp_Context.Service<Users, ",
      "{",
      '}>()("Users") {}',
      'class E extends __tsp_Data.TaggedError("E")<',
      "{}> {}",
    ]);
  });

  test("keep `error` and `service` when they are ordinary identifiers", async () => {
    const source = "const error = 1, service = 2;\nerror\nFoo {}\nservice\nBar {}\n";
    expect(await code(source)).toBe(source);
  });

  test("map the declared name back to the source", async () => {
    const source = "service Users {}";
    const { text, mappings = [] } = await transform(source);
    const names = mappings
      .map(([virtualStart, virtualLength, originalStart]) => [
        text.slice(virtualStart, virtualStart + virtualLength),
        originalStart,
      ])
      .filter(([name]) => name === "Users");
    expect(names).toEqual([
      ["Users", 8],
      ["Users", 8],
    ]);
  });
  test("arguments set the service key and the error tag", async () => {
    expect(await code('service("my/Db") Db {}')).toBe(
      'class Db extends __tsp_Context.Service<Db,  {}>()("my/Db") {}' +
        '\nimport { Context as __tsp_Context } from "effect";\n',
    );
    expect(await code('error("legacy/E") E {}')).toBe(
      'class E extends __tsp_Data.TaggedError("legacy/E")< {}> {}' +
        '\nimport { Data as __tsp_Data } from "effect";\n',
    );
  });
});

describe("throw", () => {
  test("fails the effect inside effect functions", async () => {
    expect(await code("effect function f() { throw new E(); }")).toBe(
      "function f() { return __tsp_Effect.gen(function* () { return yield* __tsp_Effect.fail(new E()); }); }" +
        IMPORT,
    );
  });

  test("stays an exception in ordinary functions", async () => {
    const source = "function f() { throw new Error(); }";
    expect(await code(source)).toBe(source);
  });
});

describe("source mappings", () => {
  test("map copied source back to its original offsets", async () => {
    const source = "effect function f() { return g()!; }";
    const { text, mappings = [] } = await transform(source);
    expect(mappings.length).toBeGreaterThan(0);
    for (const [virtualStart, virtualLength, originalStart, originalLength] of mappings) {
      expect(text.slice(virtualStart, virtualStart + virtualLength)).toBe(
        source.slice(originalStart, originalStart + originalLength),
      );
    }
  });
});
