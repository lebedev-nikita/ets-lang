import { describe, expect, test } from "vite-plus/test";
import { checkFixture } from "./tsc.ts";

describe("tsc --runExternalCode", () => {
  test("infers the types of effect functions and gen blocks", () => {
    expect(checkFixture("valid")).toEqual([]);
  });

  test("reports type errors at their .ets source positions", () => {
    expect(checkFixture("types")).toEqual([
      // `const n: string = answer()!`
      { file: "types.ets", line: 8, column: 9, code: "TS2322" },
      // `yield*` of a value that is not an Effect
      { file: "types.ets", line: 13, column: 3, code: "TS2488" },
      // `throw` in `gen Option`, which has no `fail`
      { file: "types.ets", line: 17, column: 3, code: "TS2339" },
      // `gen Math`, which has no `gen`
      { file: "types.ets", line: 20, column: 15, code: "TS2339" },
      // a field of a declared error with the wrong type
      { file: "types.ets", line: 25, column: 32, code: "TS2322" },
      // `catch` of an error that cannot happen
      { file: "types.ets", line: 30, column: 27, code: "TS2677" },
    ]);
  });

  test("reports language errors from the content mapper", () => {
    expect(checkFixture("invalid")).toEqual([
      // `!` in an ordinary function
      { file: "errors.ets", line: 6, column: 18, code: "ets1001" },
      // `!` in a function nested in an effect function
      { file: "errors.ets", line: 10, column: 32, code: "ets1001" },
      // `effect async function`
      { file: "errors.ets", line: 13, column: 1, code: "ets1002" },
      // `effect function*`
      { file: "errors.ets", line: 15, column: 1, code: "ets1003" },
      // calls that may throw, without `try`
      { file: "errors.ets", line: 20, column: 11, code: "ets1008" },
      { file: "errors.ets", line: 20, column: 24, code: "ets1008" },
      { file: "errors.ets", line: 20, column: 46, code: "ets1008" },
      // `try` without `!` as a statement
      { file: "errors.ets", line: 24, column: 3, code: "ets1006" },
      // `catch` after `try` without `!`
      { file: "errors.ets", line: 28, column: 25, code: "ets1007" },
    ]);
  });
});
