import { describe, expect, test } from "vite-plus/test";
import { checkFixture } from "./tsc.ts";

describe("tsc --runExternalCode", () => {
  test("infers the types of effect functions and gen blocks", () => {
    expect(checkFixture("valid")).toEqual([]);
  });

  test("reports type errors at their .tsp source positions", () => {
    expect(checkFixture("types")).toEqual([
      // `const n: string = answer()!`
      { file: "types.tsp", line: 8, column: 9, code: "TS2322" },
      // `yield*` of a value that is not an Effect
      { file: "types.tsp", line: 13, column: 3, code: "TS2488" },
      // `throw` in `gen Option`, which has no `fail`
      { file: "types.tsp", line: 17, column: 3, code: "TS2339" },
      // `gen Math`, which has no `gen`
      { file: "types.tsp", line: 20, column: 15, code: "TS2339" },
      // a field of a declared error with the wrong type
      { file: "types.tsp", line: 25, column: 32, code: "TS2322" },
      // `catch` of an error that cannot happen
      { file: "types.tsp", line: 30, column: 27, code: "TS2677" },
    ]);
  });

  test("type-checks defer in ordinary and effect functions", () => {
    expect(checkFixture("defer")).toEqual([]);
  });

  test("reports unknown features in tsconfig.json", () => {
    // `"features": ["effect", "pipes"]`; `effect` still applies.
    expect(checkFixture("options")).toEqual([
      { file: "tsconfig.json", line: 14, column: 43, code: "tsplus9003" },
    ]);
  });

  test("reports language errors from the content mapper", () => {
    expect(checkFixture("invalid")).toEqual([
      // `!` in an ordinary function
      { file: "errors.tsp", line: 6, column: 18, code: "tsplus1001" },
      // `!` in a function nested in an effect function
      { file: "errors.tsp", line: 10, column: 32, code: "tsplus1001" },
      // `effect async function`
      { file: "errors.tsp", line: 13, column: 1, code: "tsplus1002" },
      // `effect function*`
      { file: "errors.tsp", line: 15, column: 1, code: "tsplus1003" },
      // calls that may throw, without `try`
      { file: "errors.tsp", line: 20, column: 11, code: "tsplus1008" },
      { file: "errors.tsp", line: 20, column: 24, code: "tsplus1008" },
      { file: "errors.tsp", line: 20, column: 46, code: "tsplus1008" },
      // `try` without `!` as a statement
      { file: "errors.tsp", line: 24, column: 3, code: "tsplus1006" },
      // `catch` after `try` without `!`
      { file: "errors.tsp", line: 28, column: 25, code: "tsplus1007" },
    ]);
  });
});
