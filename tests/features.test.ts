import { join } from "node:path";
import { API } from "typescript/async";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { type Feature, loadFeatures, OptionError, parseOptions } from "../src/features.ts";
import { createTransformer, ReservedSyntax } from "../src/transform.ts";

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
    const source = "export const double = (n: number) => n * 2;\n";
    const { text, diagnostics = [] } = await createTransformer(api)(source, new Set());
    expect(text).toBe(source);
    expect(diagnostics).toEqual([]);
  });
});

describe("reserved syntax", () => {
  const codes = async (source: string, features: ReadonlySet<Feature> = new Set()) =>
    ((await createTransformer(api)(source, features)).diagnostics ?? []).map(({ code, start }) => ({
      code,
      start,
    }));

  test("forbids the non-null assertion without the effect feature", async () => {
    const source = "declare const name: string | undefined;\nname!.length;\n";
    expect(await codes(source)).toEqual([
      { code: ReservedSyntax.NonNullAssertion.code, start: source.indexOf("!") },
    ]);
  });

  test("forbids `_` as a name with and without features", async () => {
    const source = "const _ = 1;\n[1].map((_, i) => i);\nconst ok = { a: 1 }.a + x._;\n";
    const expected = [
      { code: ReservedSyntax.Underscore.code, start: source.indexOf("_") },
      { code: ReservedSyntax.Underscore.code, start: source.indexOf("(_") + 1 },
    ];
    expect(await codes(source)).toEqual(expected);
    expect(await codes(source, new Set(["effect"]))).toEqual(expected);
  });
});
