// Translates `.tsp` source to TypeScript with the enabled features.
import { MappedCodeBuilder, type TransformResult } from "ts-content-mapper";
import type { API } from "typescript/async";
import { createEffectTransformer } from "./effect.ts";
import type { Features } from "./features.ts";

/** Translates `.tsp` source with the enabled features; see {@link createTransformer}. */
export type Transformer = (source: string, features: Features) => Promise<TransformResult>;

/**
 * Creates a translator from `.tsp` source to TypeScript. Source without
 * enabled features is plain TypeScript and is returned unchanged.
 * `api` is only used to parse source text.
 */
export function createTransformer(api: API): Transformer {
  const effect = createEffectTransformer(api);
  return async (source, features) => {
    if (features.has("effect")) return effect(source);
    return new MappedCodeBuilder(source).appendVerbatim(0, source.length).build(".ts");
  };
}
