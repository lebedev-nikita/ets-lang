import { API } from "typescript/sync";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { createTransformer, EtsError } from "../src/transform.ts";

const api = new API();
afterAll(() => api.close());
const transform = createTransformer(api);

const IMPORT = '\nimport { Effect as __ets_Effect } from "effect";\n';

const code = (source: string) => transform(source).text;
const errorCodes = (source: string) => transform(source).diagnostics?.map((d) => d.code);

describe("effect functions", () => {
  test("wraps a block body in Effect.gen", () => {
    expect(code("export effect function f(a: number) {\n  return a;\n}")).toBe(
      "export function f(a: number) { return __ets_Effect.gen(function* () {\n  return a;\n}); }" +
        IMPORT,
    );
  });

  test("wraps an expression body of an arrow function", () => {
    expect(code("const f = effect (a: number) => a;")).toBe(
      "const f = (a: number) => __ets_Effect.gen(function* () { return a });" + IMPORT,
    );
  });

  test("supports function expressions and parameter names without parentheses", () => {
    expect(code("const f = effect function () {}, g = effect x => x;")).toBe(
      "const f = function () { return __ets_Effect.gen(function* () {}); }, " +
        "g = x => __ets_Effect.gen(function* () { return x });" +
        IMPORT,
    );
  });

  test("keeps `effect` when it is an ordinary identifier", () => {
    const source = "const effect = (x: number) => x;\neffect(1);\neffect\nfoo();\n";
    expect(code(source)).toBe(source);
  });

  test("ignores `effect function` inside strings, templates and regular expressions", () => {
    const source =
      'const a = "effect function";\n' +
      "const b = `${1}effect function${`${2}`}`;\n" +
      "const c = /effect function/;\n";
    expect(code(source)).toBe(source);
  });

  test("finds markers after template literals and regular expressions", () => {
    expect(code("const a = `${{}}`, r = /}/;\neffect function f() {}")).toBe(
      "const a = `${{}}`, r = /}/;\nfunction f() { return __ets_Effect.gen(function* () {}); }" +
        IMPORT,
    );
  });

  test("cannot be async or a generator", () => {
    expect(errorCodes("effect async function f() {}")).toEqual([EtsError.AsyncEffectFunction.code]);
    expect(errorCodes("effect function* f() {}")).toEqual([EtsError.GeneratorEffectFunction.code]);
  });
});

describe("`!`", () => {
  test("unwraps with yield*", () => {
    expect(code("effect function f() { return g()!.name; }")).toBe(
      "function f() { return __ets_Effect.gen(function* () { return (yield* g()).name; }); }" +
        IMPORT,
    );
  });

  test("unwraps nested operands inside out", () => {
    expect(code("effect function f() { return g(h()!)!; }")).toBe(
      "function f() { return __ets_Effect.gen(function* () { return (yield* g((yield* h()))); }); }" +
        IMPORT,
    );
  });

  test("is an error outside effect functions", () => {
    const result = transform("function f() { return g()!; }");
    expect(result.text).toBe("function f() { return g(); }");
    expect(result.diagnostics).toEqual([
      { ...EtsError.UnwrapOutsideGenerator, start: 25, length: 1 },
    ]);
  });

  test("is an error in nested functions, classes and parameter defaults", () => {
    const source =
      "effect function f(a = g()!) {\n" +
      "  const h = () => g()!;\n" +
      "  class C { x = g()!; }\n" +
      "}";
    expect(errorCodes(source)).toEqual(Array(3).fill(EtsError.UnwrapOutsideGenerator.code));
  });
});

describe("gen blocks", () => {
  test("translate to M.gen", () => {
    expect(code("const o = gen Option {\n  return x! + 1;\n};")).toBe(
      "const o = Option.gen(function* () {\n  return (yield* x) + 1;\n});",
    );
  });

  test("accept a dotted module name", () => {
    expect(code("const a = gen My.Module { return 1 };")).toBe(
      "const a = My.Module.gen(function* () { return 1 });",
    );
  });

  test("allow member access after the block", () => {
    expect(code("const p = gen Effect { return 1 }.pipe(f);\nconst q = 2;")).toBe(
      "const p = Effect.gen(function* () { return 1 }).pipe(f);\nconst q = 2;",
    );
  });

  test("fail with M.fail on throw", () => {
    expect(code("const r = gen Result { throw e; };")).toBe(
      "const r = Result.gen(function* () { return yield* Result.fail(e); });",
    );
  });

  test("own the `!` and `throw` inside them", () => {
    expect(code("effect function f() { const o = gen Option { return a! }; throw e; }")).toBe(
      "function f() { return __ets_Effect.gen(function* () { " +
        "const o = Option.gen(function* () { return (yield* a) }); " +
        "return yield* __ets_Effect.fail(e); }); }" +
        IMPORT,
    );
  });

  test("keep `gen` when it is an ordinary identifier", () => {
    const source = "const gen = 1;\ngen\nfoo\n{ }\neffect\nfunction f() {}\n";
    expect(code(source)).toBe(source);
  });

  test("map the module name, `gen` and `throw` back to the source", () => {
    const source = "const r = gen Result { throw e; };";
    const { text, mappings = [] } = transform(source);
    const mapped = mappings.map(([virtualStart, virtualLength, originalStart, originalLength]) => [
      text.slice(virtualStart, virtualStart + virtualLength),
      source.slice(originalStart, originalStart + originalLength),
    ]);
    expect(mapped).toContainEqual(["Result", "Result"]);
    expect(mapped).toContainEqual(["gen", "gen"]);
    expect(mapped).toContainEqual(["fail", "throw"]);
  });
});

describe("throw", () => {
  test("fails the effect inside effect functions", () => {
    expect(code("effect function f() { throw new E(); }")).toBe(
      "function f() { return __ets_Effect.gen(function* () { return yield* __ets_Effect.fail(new E()); }); }" +
        IMPORT,
    );
  });

  test("stays an exception in ordinary functions", () => {
    const source = "function f() { throw new Error(); }";
    expect(code(source)).toBe(source);
  });
});

describe("source mappings", () => {
  test("map copied source back to its original offsets", () => {
    const source = "effect function f() { return g()!; }";
    const { text, mappings = [] } = transform(source);
    expect(mappings.length).toBeGreaterThan(0);
    for (const [virtualStart, virtualLength, originalStart, originalLength] of mappings) {
      expect(text.slice(virtualStart, virtualStart + virtualLength)).toBe(
        source.slice(originalStart, originalStart + originalLength),
      );
    }
  });
});
