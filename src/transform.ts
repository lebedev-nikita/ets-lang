// Translates `.tsp` source to TypeScript with the enabled features.
import type { Node } from "typescript/ast";
import { SyntaxKind } from "typescript/ast";
import { isNonNullExpression } from "typescript/ast/is";
import type { API } from "typescript/async";
import {
  type ContentMapperDiagnostic,
  MappedCodeBuilder,
  type TransformResult,
} from "ts-content-mapper";
import type { Features } from "./features.ts";
import { tokenize } from "./tokens.ts";
import { createTranslator } from "./translate.ts";

/** Translates `.tsp` source with the enabled features; see {@link createTransformer}. */
export type Transformer = (source: string, features: Features) => Promise<TransformResult>;

/**
 * TypeScript syntax that TS Plus reserves for its features, so that enabling a
 * feature never changes the meaning of code that compiled without it.
 */
export const ReservedSyntax = {
  NonNullAssertion: {
    code: 2001,
    messageText:
      "TS Plus has no non-null assertion: `!` is reserved for the `effect` feature. Check for `null` or `undefined` instead.",
  },
  Underscore: {
    code: 2002,
    messageText: "`_` is reserved and cannot be used as a name.",
  },
} as const satisfies Record<string, { code: number; messageText: string }>;

/**
 * Creates a translator from `.tsp` source to TypeScript. Source without
 * enabled features is TypeScript without the reserved syntax, and is returned
 * unchanged. `api` is only used to parse source text.
 */
export function createTransformer(api: API): Transformer {
  const translate = createTranslator(api);
  return async (source, features) => {
    const reserved = findUnderscores(source);
    // With `effect`, `!` unwraps; the translator reports it where it cannot.
    if (!features.has("effect")) reserved.push(...(await findNonNullAssertions(api, source)));
    const result: TransformResult =
      features.size > 0
        ? await translate(source, features)
        : new MappedCodeBuilder(source).appendVerbatim(0, source.length).build(".ts");
    return { ...result, diagnostics: [...reserved, ...(result.diagnostics ?? [])] };
  };
}

/** `_` used as a name; a property `_` after `.` is allowed. */
function findUnderscores(source: string): ContentMapperDiagnostic[] {
  const tokens = tokenize(source);
  return tokens.flatMap((token, index) => {
    const previous = tokens[index - 1]?.kind;
    const isProperty = previous === SyntaxKind.DotToken || previous === SyntaxKind.QuestionDotToken;
    return token.kind === SyntaxKind.Identifier && token.value === "_" && !isProperty
      ? [{ ...ReservedSyntax.Underscore, start: token.start, length: 1 }]
      : [];
  });
}

/**
 * Non-null assertions, `x!`. Syntax of other features does not parse as
 * TypeScript, so the parser recovers around it.
 */
async function findNonNullAssertions(api: API, source: string): Promise<ContentMapperDiagnostic[]> {
  await using retained = await api.createSourceFile("/tsplus/source.ts", source);
  const diagnostics: ContentMapperDiagnostic[] = [];
  const visit = (node: Node): void => {
    if (isNonNullExpression(node)) {
      diagnostics.push({ ...ReservedSyntax.NonNullAssertion, start: node.end - 1, length: 1 });
    }
    node.forEachChild(visit);
  };
  visit(retained.sourceFile);
  return diagnostics;
}
