import { API } from "typescript/async";
import { afterAll, describe, expect, test } from "vite-plus/test";
import type { Feature } from "../src/features.ts";
import { createTransformer } from "../src/transform.ts";
import { LanguageError } from "../src/translate.ts";

const api = new API();
afterAll(() => api.close());
const transform = createTransformer(api);

const translate = (source: string, features: readonly Feature[] = ["defer"]) =>
  transform(source, new Set(features));
const code = async (source: string, features?: readonly Feature[]) =>
  (await translate(source, features)).text;
const errorCodes = async (source: string, features?: readonly Feature[]) =>
  ((await translate(source, features)).diagnostics ?? []).map((d) => d.code);

describe("defer", () => {
  test("becomes a using declaration outside effect functions", async () => {
    const output = await code("function f() {\n  defer close();\n  defer {\n    log();\n  }\n}\n");
    expect(output).toContain(
      "function f() {\n  using __tsp_defer0 = __tsp_defer(() => { close(); });\n" +
        "  using __tsp_defer1 = __tsp_defer(() => { {\n    log();\n  } });\n}\n",
    );
    expect(output).toContain("function __tsp_defer(run: () => unknown): Disposable");
  });

  test("becomes await using when the deferred code awaits", async () => {
    expect(await code("async function f() {\n  defer await close();\n}\n")).toContain(
      "await using __tsp_defer0 = __tsp_deferAsync(async () => { await close(); });",
    );
  });

  test("becomes a finalizer of a scoped effect in effect functions", async () => {
    const output = await code("effect function f() {\n  defer close()!;\n  return 1;\n}\n", [
      "effect",
      "defer",
    ]);
    expect(output).toContain(
      "  return yield* __tsp_Effect.scoped(__tsp_Effect.gen(function* () { " +
        "yield* __tsp_Effect.addFinalizer(() => __tsp_Effect.gen(function* () { (yield* close()); }));\n" +
        "  return 1;\n})); ",
    );
  });

  test("returns through the scoped effect of a nested block", async () => {
    const output = await code(
      "effect function f(n: number) {\n  if (n > 0) {\n    defer close();\n    return 1;\n  }\n  return 2;\n}\n",
      ["effect", "defer"],
    );
    expect(output).toContain("const __tsp_result0 = yield* __tsp_Effect.scoped(");
    expect(output).toContain("    return { value: 1 };\n");
    expect(output).toContain(
      "})); if (__tsp_result0 !== undefined) return __tsp_result0.value; }\n  return 2;",
    );
  });

  test("keeps line numbers", async () => {
    const source =
      "effect function f() {\n  defer {\n    a();\n  }\n  if (x) {\n    defer b();\n  }\n}\n";
    const output = await code(source, ["effect", "defer"]);
    expect(output.split("\n").slice(0, 9)).toHaveLength(9);
    expect(output.indexOf("a()")).toBeLessThan(output.indexOf("b()"));
    expect(output.split("\n").findIndex((line) => line.includes("b()"))).toBe(5);
  });

  test("leaves defer as an identifier elsewhere", async () => {
    const source =
      "function f() {\n  const defer = (x: number) => x;\n  defer(1);\n  defer.call;\n}\n";
    expect(await code(source)).toBe(source);
  });

  test("is not recognized without the feature", async () => {
    expect(await errorCodes("function f() {\n  defer close();\n}\n", ["effect"])).toEqual([]);
    expect(await code("function f() {\n  defer close();\n}\n", ["effect"])).not.toContain("using");
  });

  test("reports defer outside blocks and code that leaves it", async () => {
    expect(await errorCodes("defer close();\n")).toEqual([LanguageError.DeferAtTopLevel.code]);
    expect(await errorCodes("function f() {\n  if (x) defer close();\n}\n")).toEqual([
      LanguageError.DeferOutsideBlock.code,
    ]);
    expect(
      await errorCodes(
        "function f() {\n  for (;;) {\n    defer {\n      if (x) return;\n      break;\n      for (;;) break;\n    }\n  }\n}\n",
      ),
    ).toEqual([LanguageError.DeferExit.code, LanguageError.DeferExit.code]);
  });

  test("reports jumps out of a block with defer in effect functions", async () => {
    expect(
      await errorCodes(
        "effect function f() {\n  for (const x of xs) {\n    defer close();\n    if (x) continue;\n    for (;;) break;\n  }\n}\n",
        ["effect", "defer"],
      ),
    ).toEqual([LanguageError.DeferJump.code]);
  });

  test("reports defer in gen blocks", async () => {
    expect(
      await errorCodes("const x = gen(Option) {\n  defer close();\n  return 1;\n};\n", [
        "effect",
        "defer",
      ]),
    ).toEqual([LanguageError.DeferInGenBlock.code]);
  });
});
