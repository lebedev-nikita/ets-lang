// TS Plus features and the project options that enable them.
//
// A project enables features in the options of its TS Plus entry in
// `contentMappers` of tsconfig.json:
//
//   "contentMappers": [
//     { "package": "tsplus", "extensions": [".tsp"], "options": { "features": ["effect"] } }
//   ]
//
// Without enabled features, a `.tsp` file is plain TypeScript.
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import type { OptionDiagnostic } from "ts-content-mapper";
import type { API } from "typescript/async";

/** Features in the order in which they were added to the language. */
export const FEATURES = ["effect", "defer"] as const;

export type Feature = (typeof FEATURES)[number];

/** Enabled features. */
export type Features = ReadonlySet<Feature>;

/** Errors in the options of the TS Plus entry in `contentMappers`. */
export const OptionError = {
  InvalidOptions: { code: 9001, messageText: "TS Plus options must be an object." },
  InvalidFeatures: {
    code: 9002,
    messageText: "`features` must be an array of feature names.",
  },
  UnknownFeature: {
    code: 9003,
    messageText: `Unknown TS Plus feature. Known features: ${FEATURES.join(", ")}.`,
  },
} as const satisfies Record<string, { code: number; messageText: string }>;

export interface ParsedOptions {
  readonly features: Features;
  /** Problems with the options; the features that were understood still apply. */
  readonly diagnostics: readonly OptionDiagnostic[];
}

/** Reads the options of the TS Plus entry in `contentMappers`. */
export function parseOptions(options: unknown): ParsedOptions {
  if (options === undefined) return { features: new Set(), diagnostics: [] };
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    return { features: new Set(), diagnostics: [{ path: [], ...OptionError.InvalidOptions }] };
  }
  const { features } = options as { features?: unknown };
  if (features === undefined) return { features: new Set(), diagnostics: [] };
  if (!Array.isArray(features)) {
    return {
      features: new Set(),
      diagnostics: [{ path: ["features"], ...OptionError.InvalidFeatures }],
    };
  }
  const enabled = new Set<Feature>();
  const diagnostics: OptionDiagnostic[] = [];
  features.forEach((feature: unknown, index) => {
    if (isFeature(feature)) enabled.add(feature);
    else diagnostics.push({ path: ["features", index], ...OptionError.UnknownFeature });
  });
  return { features: enabled, diagnostics };
}

function isFeature(value: unknown): value is Feature {
  return FEATURES.some((feature) => feature === value);
}

/**
 * The features of the project of `fileName`, for tools that run outside
 * TypeScript: the options of the nearest tsconfig.json at or above the file
 * whose `contentMappers` handle `.tsp`. `extends` is not followed.
 */
export async function loadFeatures(api: API, fileName: string): Promise<Features> {
  for (let directory = dirname(fileName); ; directory = dirname(directory)) {
    const tsconfig = join(directory, "tsconfig.json");
    if (existsSync(tsconfig)) {
      const { config } = await api.readConfigFile(tsconfig);
      const mappers = (config as { contentMappers?: unknown } | undefined)?.contentMappers;
      const entry = Array.isArray(mappers)
        ? (mappers as { extensions?: unknown; options?: unknown }[]).find(
            (mapper) => Array.isArray(mapper.extensions) && mapper.extensions.includes(".tsp"),
          )
        : undefined;
      if (entry !== undefined) return parseOptions(entry.options).features;
    }
    if (dirname(directory) === directory) return new Set();
  }
}
