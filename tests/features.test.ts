import { join } from "node:path";
import { API } from "typescript/async";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { loadFeatures, OptionError, parseOptions } from "../src/features.ts";
import { createTransformer } from "../src/transform.ts";

const api = new API();
afterAll(() => api.close());
const fixtures = join(import.meta.dirname, "fixtures");

describe("features", () => {
  test("are read from the options of the content mapper", () => {
    expect(parseOptions({ features: ["effect"] })).toEqual({
      features: new Set(["effect"]),
      diagnostics: [],
    });
    expect(parseOptions(undefined).features).toEqual(new Set());
    expect(parseOptions({}).features).toEqual(new Set());
  });

  test("report invalid options", () => {
    expect(parseOptions("effect").diagnostics).toEqual([
      { path: [], ...OptionError.InvalidOptions },
    ]);
    expect(parseOptions({ features: "effect" }).diagnostics).toEqual([
      { path: ["features"], ...OptionError.InvalidFeatures },
    ]);
    expect(parseOptions({ features: ["effect", "pipes"] })).toEqual({
      features: new Set(["effect"]),
      diagnostics: [{ path: ["features", 1], ...OptionError.UnknownFeature }],
    });
  });

  test("come from the nearest tsconfig.json for tools outside TypeScript", async () => {
    expect(await loadFeatures(api, join(fixtures, "valid", "gen.tsp"))).toEqual(
      new Set(["effect"]),
    );
    // The repository's tsconfig.json has no TS Plus entry.
    expect(await loadFeatures(api, join(fixtures, "inferred", "scratch.tsp"))).toEqual(new Set());
  });

  test("leave source without enabled features unchanged", async () => {
    const source = "effect function f() {\n  return g()!;\n}\n";
    const { text, diagnostics = [] } = await createTransformer(api)(source, new Set());
    expect(text).toBe(source);
    expect(diagnostics).toEqual([]);
  });
});
