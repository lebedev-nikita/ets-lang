import { type Node, NodeFlags, type SourceFile, SyntaxKind } from "typescript/ast";
import {
  isArrowFunction,
  isBlock,
  isFunctionDeclaration,
  isFunctionExpression,
  isMethodDeclaration,
  isNonNullExpression,
  isParenthesizedExpression,
  isThrowStatement,
  isTypeAliasDeclaration,
  isTypeLiteralNode,
} from "typescript/ast/is";
import { createScanner } from "typescript/ast/scanner";
import type { API } from "typescript/async";
import {
  type ContentMapperDiagnostic,
  MappedCodeBuilder,
  type TransformResult,
} from "ts-content-mapper";

/** Names under which generated code imports modules of `effect`. */
const EFFECT = "__ets_Effect";
const DATA = "__ets_Data";
const CONTEXT = "__ets_Context";
const LAYER = "__ets_Layer";

/** Language errors that the translator detects without type information. */
export const EtsError = {
  UnwrapOutsideGenerator: {
    code: 1001,
    messageText: "`!` can only be used in an effect function, an effect block or a generator.",
  },
  AsyncEffectFunction: {
    code: 1002,
    messageText: "An effect function cannot be async.",
  },
  GeneratorEffectFunction: {
    code: 1003,
    messageText: "An effect function cannot be a generator.",
  },
} as const satisfies Record<string, { code: number; messageText: string }>;

type EtsError = (typeof EtsError)[keyof typeof EtsError];

/** Translates `.ets` source to TypeScript; see {@link createTransformer}. */
export type Transformer = (source: string) => Promise<TransformResult>;

interface Range {
  readonly start: number;
  readonly end: number;
}

/**
 * A contextual keyword with optional arguments, `keyword(args)`, in front of
 * the code it applies to. `start` and `end` span the keyword and arguments.
 */
interface MarkerBase extends Range {
  readonly keyword: Range & { readonly name: Keyword };
  /** Text between the parentheses after the keyword. */
  readonly args: Range | undefined;
  /** Start of the token after the marker. */
  readonly next: number;
}

/** `effect` or `gen(M)` in front of a function, an arrow function or a method. */
interface FunctionMarker extends MarkerBase {
  readonly kind: "function";
}

/** `effect { ... }` or `gen(M) { ... }`. */
interface BlockMarker extends MarkerBase {
  readonly kind: "block";
  /** Position of the opening brace. */
  readonly open: number;
  /** Position after the closing brace. */
  readonly close: number;
}

/** `error Name { ... }` or `service Name { ... }`, with optional arguments. */
interface DeclarationMarker extends MarkerBase {
  readonly kind: "declaration";
  readonly name: Range;
  readonly open: number;
  readonly close: number;
}

/** `layer(Service) Name { ... }` or `layer(Service) Name(params) { ... }`. */
interface LayerMarker extends MarkerBase {
  readonly kind: "layer";
  readonly name: Range;
  /** Whether the name is followed by a parameter list. */
  readonly hasParameters: boolean;
}

type Marker = FunctionMarker | BlockMarker | DeclarationMarker | LayerMarker;

const KEYWORDS = ["effect", "gen", "error", "service", "layer"] as const;
type Keyword = (typeof KEYWORDS)[number];

/** Generated text: synthesized, a copy of a source range, or text mapped to a source range. */
type Piece = string | { readonly copy: Range } | { readonly atom: string; readonly to: Range };

interface Edit extends Range {
  /** Replaces the source range; an insertion when `start === end`. */
  readonly pieces: readonly Piece[];
  /** Emission order; breaks ties between edits at the same position. */
  readonly seq: number;
}

/**
 * The generator that `!`, `throw` and `return` refer to: an effect, a module
 * `M` with `M.gen` and `M.fail`, or a plain generator function.
 */
type Context =
  | { readonly kind: "effect" }
  | { readonly kind: "module"; readonly module: Range }
  | { readonly kind: "generator" };

const FUNCTION_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.Constructor,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
]);

/** Nodes whose children never run inside an enclosing generator. */
const SCOPE_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.ClassDeclaration,
  SyntaxKind.ClassExpression,
  SyntaxKind.ClassStaticBlockDeclaration,
]);

/**
 * Creates a translator from `.ets` source to TypeScript.
 *
 * Translation never adds or removes line breaks before the end of the source,
 * so line numbers in stack traces match the source even without source maps.
 * The translation is purely syntactic; `api` is only used to parse source text.
 * Source text is copied as is and mapped back to the source; generated glue
 * code is unmapped.
 */
export function createTransformer(api: API): Transformer {
  const parse = async (markers: readonly Marker[], source: string) => {
    const prepared = prepare(source, markers);
    const retained = await api.createSourceFile("/ets/source.ts", prepared.text);
    const parsed = { sourceFile: retained.sourceFile, toSource: prepared.toSource };
    return { parsed, matched: matchMarkers(source, parsed, markers), retained };
  };

  return async (source) => {
    const candidates = findMarkerCandidates(source);
    let result = await parse(candidates, source);
    await using _first = result.retained;

    // Some candidates were ordinary code, such as an identifier named `effect`; restore them.
    await using _second =
      result.matched.size < candidates.length
        ? (result = await parse([...result.matched.values()], source)).retained
        : undefined;

    return translate(source, result.parsed, result.matched);
  };
}

interface Parsed {
  readonly sourceFile: SourceFile;
  /** Converts a position in the parsed text to the source position. */
  readonly toSource: (position: number) => number;
}

/**
 * Rewrites markers into plain TypeScript that the parser accepts:
 *
 * - a function marker is replaced with spaces;
 * - `effect {` and `gen(M) {` become `(()=>{`, and `)` follows the block, so
 *   the block parses as a parenthesized arrow function body that allows
 *   `return` and member access after it;
 * - `error Name {` and `service Name {` become `type Name={`, so the body
 *   parses as a type literal;
 * - `layer(S) Name` becomes `function Name`, with `()` added when the layer
 *   has no parameters, so the body parses as a function body.
 *
 * Positions in the parse tree are converted back to source positions.
 */
function prepare(source: string, markers: readonly Marker[]) {
  const edits: { start: number; end: number; text: string }[] = [];
  for (const marker of markers) {
    switch (marker.kind) {
      case "function":
        edits.push({ ...marker, text: " ".repeat(marker.end - marker.start) });
        break;
      case "block":
        edits.push({ start: marker.start, end: marker.end, text: "(()=>" });
        edits.push({ start: marker.close, end: marker.close, text: ")" });
        break;
      case "declaration":
        edits.push({ start: marker.start, end: marker.name.start, text: "type " });
        edits.push({ start: marker.name.end, end: marker.open, text: "=" });
        break;
      case "layer":
        edits.push({ start: marker.start, end: marker.name.start, text: "function " });
        if (!marker.hasParameters) {
          edits.push({ start: marker.name.end, end: marker.name.end, text: "()" });
        }
        break;
    }
  }
  edits.sort((a, b) => a.start - b.start || a.end - b.end);

  // Source text copied into the parsed text: [parse start, source start, length].
  const copied: [number, number, number][] = [];
  let text = "";
  let cursor = 0;
  const copy = (end: number) => {
    copied.push([text.length, cursor, end - cursor]);
    text += source.slice(cursor, end);
  };
  for (const { start, end, text: replacement } of edits) {
    copy(start);
    text += replacement;
    cursor = end;
  }
  copy(source.length);

  const toSource = (position: number) => {
    let low = 0;
    let high = copied.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((copied[middle]?.[0] ?? 0) <= position) low = middle;
      else high = middle - 1;
    }
    const [parseStart, sourceStart, length] = copied[low] ?? [0, 0, 0];
    // Positions inside replaced text map to the end of the preceding copy.
    return sourceStart + Math.min(position - parseStart, length);
  };
  return { text, toSource };
}

function translate(
  source: string,
  { sourceFile, toSource }: Parsed,
  markers: ReadonlyMap<Node, Marker>,
): TransformResult {
  const edits: Edit[] = [];
  const diagnostics: ContentMapperDiagnostic[] = [];
  const imports = new Set<string>();
  const edit = (start: number, end: number, ...pieces: Piece[]) => {
    edits.push({ start, end, pieces, seq: edits.length });
  };
  const report = (error: EtsError, { start, end }: Range) => {
    diagnostics.push({ ...error, start, length: end - start });
  };
  const startOf = (node: Node) => toSource(node.getStart(sourceFile));
  const endOf = (node: Node) => toSource(node.end);
  const effectModule = (): Piece => {
    imports.add(`Effect as ${EFFECT}`);
    return EFFECT;
  };

  /** The context of a marker and the pieces that call its `gen` function. */
  const generatorOf = (marker: MarkerBase): { context: Context; gen: Piece[] } => {
    if (marker.keyword.name === "gen" && marker.args !== undefined) {
      // Mapped so that a module without `gen` is reported at the keyword.
      const gen = { atom: "gen", to: marker.keyword };
      return {
        context: { kind: "module", module: marker.args },
        gen: [{ copy: marker.args }, ".", gen],
      };
    }
    return { context: { kind: "effect" }, gen: [effectModule(), ".gen"] };
  };

  /** `.pipe(Effect.withSpan(args))` for `effect(args)`. */
  const spanOf = (marker: MarkerBase): Piece[] =>
    marker.keyword.name === "effect" && marker.args !== undefined
      ? [".pipe(", effectModule(), ".withSpan(", { copy: marker.args }, "))"]
      : [];

  const visit = (node: Node, context: Context | undefined): void => {
    const marker = markers.get(node);
    if (marker?.kind === "block" && isArrowFunction(node)) {
      visitBlock(node.body, marker);
      return;
    }
    if (marker?.kind === "declaration") {
      visitDeclaration(marker);
      return;
    }
    if (marker?.kind === "layer") {
      visitLayer(node, marker);
      return;
    }
    if (FUNCTION_KINDS.has(node.kind)) {
      visitFunction(node, marker?.kind === "function" ? marker : undefined);
      return;
    }
    if (SCOPE_KINDS.has(node.kind)) {
      node.forEachChild((child) => visit(child, undefined));
      return;
    }
    if (isParenthesizedExpression(node) && markers.get(node.expression)?.kind === "block") {
      // The parentheses exist only in the parsed text.
      visit(node.expression, context);
      return;
    }
    if (isNonNullExpression(node)) {
      const bang = { start: endOf(node) - 1, end: endOf(node) };
      if (context === undefined) {
        report(EtsError.UnwrapOutsideGenerator, bang);
        visit(node.expression, context);
        edit(bang.start, bang.end);
        return;
      }
      edit(startOf(node), startOf(node), "(yield* ");
      visit(node.expression, context);
      edit(bang.start, bang.end, ")");
      return;
    }
    if (isThrowStatement(node) && context !== undefined && context.kind !== "generator") {
      const keyword = { start: startOf(node), end: startOf(node) + "throw".length };
      const fail: Piece[] =
        context.kind === "effect"
          ? [effectModule(), ".fail("]
          : // Mapped so that a module without `fail` is reported at `throw`.
            [{ copy: context.module }, ".", { atom: "fail", to: keyword }, "("];
      edit(keyword.start, startOf(node.expression), "return yield* ", ...fail);
      visit(node.expression, context);
      edit(endOf(node.expression), endOf(node.expression), ")");
      return;
    }
    node.forEachChild((child) => visit(child, context));
  };

  const visitFunction = (node: Node, marker: FunctionMarker | undefined): void => {
    const body = (node as { body?: Node }).body;
    const isGenerator = (node as { asteriskToken?: Node }).asteriskToken !== undefined;
    // Parameters, type parameters and the return type never run inside the
    // enclosing generator, and neither does the body of an ordinary function.
    // `!` works in the body of a plain generator function.
    if (marker === undefined || body === undefined) {
      const bodyContext: Context | undefined = isGenerator ? { kind: "generator" } : undefined;
      node.forEachChild((child) => visit(child, child === body ? bodyContext : undefined));
      return;
    }

    edit(marker.start, marker.next);
    if (modifiers(node).some((m) => m.kind === SyntaxKind.AsyncKeyword)) {
      report(EtsError.AsyncEffectFunction, marker.keyword);
    }
    if (isGenerator) report(EtsError.GeneratorEffectFunction, marker.keyword);

    node.forEachChild((child) => {
      if (child !== body) visit(child, undefined);
    });

    const { context, gen } = generatorOf(marker);
    const span = spanOf(marker);
    if (isBlock(body)) {
      const open = startOf(body) + 1;
      edit(open, open, " return ", ...gen, "(function* () {");
      visit(body, context);
      edit(endOf(body) - 1, endOf(body) - 1, "})", ...span, "; ");
    } else {
      const start = startOf(body);
      edit(start, start, ...gen, "(function* () { return ");
      visit(body, context);
      edit(endOf(body), endOf(body), " })", ...span);
    }
  };

  /**
   * `effect { ... }` and `gen(M) { ... }` become `M.gen(function* () { ... })`;
   * `effect(args) { ... }` adds a span.
   */
  const visitBlock = (body: Node, marker: BlockMarker): void => {
    const { context, gen } = generatorOf(marker);
    // Whitespace before `{` is kept, so line numbers do not change.
    edit(marker.start, marker.end, ...gen, "(function* ()");
    visit(body, context);
    edit(marker.close, marker.close, ")", ...spanOf(marker));
  };

  /**
   * `error X { ... }` becomes `class X extends Data.TaggedError("X")<{ ... }> {}`;
   * `service X { ... }` becomes `class X extends Context.Service<X, { ... }>()("X") {}`.
   * Arguments replace the default tag or key. The body is a type and is copied as is.
   */
  const visitDeclaration = ({ keyword, args, start, name, close }: DeclarationMarker): void => {
    const key: Piece =
      args === undefined ? JSON.stringify(source.slice(name.start, name.end)) : { copy: args };
    edit(start, name.start, "class ");
    if (keyword.name === "error") {
      imports.add(`Data as ${DATA}`);
      edit(name.end, name.end, ` extends ${DATA}.TaggedError(`, key, ")<");
      edit(close, close, "> {}");
    } else {
      imports.add(`Context as ${CONTEXT}`);
      edit(name.end, name.end, ` extends ${CONTEXT}.Service<`, { copy: name }, ", ");
      edit(close, close, ">()(", key, ") {}");
    }
  };

  /**
   * `layer(S) Name { ... }` becomes a constant and `layer(S) Name(params) { ... }`
   * a function; both build `Layer.effect(S, Effect.gen(function* () { ... }))`.
   */
  const visitLayer = (node: Node, marker: LayerMarker): void => {
    const body = (node as { body?: Node }).body;
    if (body === undefined || marker.args === undefined) return;
    imports.add(`Layer as ${LAYER}`);
    const layer: Piece[] = [
      `${LAYER}.effect(`,
      { copy: marker.args },
      ", ",
      effectModule(),
      ".gen(function* () ",
    ];
    const open = startOf(body);
    const close = endOf(body);

    if (marker.hasParameters) {
      edit(marker.start, marker.name.start, "function ");
      node.forEachChild((child) => {
        if (child !== body) visit(child, undefined);
      });
      edit(open + 1, open + 1, " return ", ...layer, "{");
      visit(body, { kind: "effect" });
      edit(close - 1, close - 1, "})); ");
    } else {
      edit(marker.start, marker.name.start, "const ");
      edit(marker.name.end, marker.name.end, " = ", ...layer);
      visit(body, { kind: "effect" });
      edit(close, close, "));");
    }
  };

  visit(sourceFile, undefined);
  return generate(source, edits, diagnostics, [...imports]);
}

function modifiers(node: Node): readonly Node[] {
  return (node as { modifiers?: readonly Node[] }).modifiers ?? [];
}

interface Token extends Range {
  readonly kind: SyntaxKind;
  readonly value: string;
  readonly lineBreakBefore: boolean;
  /** Index of the matching bracket, for `(`, `)`, `{`, `}`, `[` and `]`. */
  match?: number;
}

/**
 * Splits source into tokens and pairs up brackets. Template literals and
 * regular expressions are tokenized as such, so their contents are not code.
 */
function tokenize(source: string): Token[] {
  const scanner = createScanner(true, undefined, source);
  const tokens: Token[] = [];
  // Indices of open brackets.
  const open: number[] = [];
  // Number of open brackets at each `${` of a template literal.
  const templateDepths: number[] = [];

  for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) {
    if (kind === SyntaxKind.CloseBraceToken && templateDepths.at(-1) === open.length) {
      templateDepths.pop();
      kind = scanner.reScanTemplateToken(false);
    }
    if (
      (kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) &&
      !OPERAND_END_KINDS.has(tokens.at(-1)?.kind ?? SyntaxKind.Unknown)
    ) {
      kind = scanner.reScanSlashToken();
    }
    const index = tokens.length;
    tokens.push({
      kind,
      start: scanner.getTokenStart(),
      end: scanner.getTokenEnd(),
      value: scanner.getTokenValue(),
      lineBreakBefore: scanner.hasPrecedingLineBreak(),
    });

    if (kind === SyntaxKind.TemplateHead || kind === SyntaxKind.TemplateMiddle) {
      templateDepths.push(open.length);
    } else if (OPEN_BRACKETS.has(kind)) {
      open.push(index);
    } else if (CLOSE_BRACKETS.has(kind)) {
      const opening = open.pop();
      const token = tokens[index];
      const openToken = opening === undefined ? undefined : tokens[opening];
      if (token !== undefined && openToken !== undefined && opening !== undefined) {
        token.match = opening;
        openToken.match = index;
      }
    }
  }
  return tokens;
}

const OPEN_BRACKETS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.OpenParenToken,
  SyntaxKind.OpenBraceToken,
  SyntaxKind.OpenBracketToken,
]);

const CLOSE_BRACKETS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.CloseParenToken,
  SyntaxKind.CloseBraceToken,
  SyntaxKind.CloseBracketToken,
]);

/**
 * Finds candidate markers: a keyword from {@link KEYWORDS}, optional arguments
 * in parentheses, then the code it applies to:
 *
 * - `effect` and `gen(M)` before `{`, or before a token that can start a
 *   function or a method: `function`, `async`, a name, `(` or `<`;
 * - `error` and `service` before `Name {`;
 * - `layer(S)` before `Name {` or `Name(params) {`.
 *
 * `effect (x) => ...` is an arrow function, not arguments: parentheses
 * followed by `=>` or `:` are its parameters.
 *
 * Like `async`, a marker and the token after it must be on the same line:
 * otherwise automatic semicolon insertion makes the marker a separate
 * statement. All keywords are contextual, so candidates are verified against
 * the parse tree.
 */
function findMarkerCandidates(source: string): Marker[] {
  const tokens = tokenize(source);
  const candidates: Marker[] = [];
  // Arguments of a marker are ordinary expressions, not markers.
  let argumentsEnd = -1;

  for (let index = 0; index < tokens.length; index++) {
    const keyword = tokens[index];
    if (
      keyword === undefined ||
      keyword.start < argumentsEnd ||
      keyword.kind !== SyntaxKind.Identifier ||
      !(KEYWORDS as readonly string[]).includes(keyword.value) ||
      tokens[index - 1]?.kind === SyntaxKind.DotToken
    ) {
      continue;
    }
    const name = keyword.value as Keyword;

    // Optional arguments.
    let nextIndex = index + 1;
    let args: Range | undefined;
    const open = tokens[nextIndex];
    if (
      open?.kind === SyntaxKind.OpenParenToken &&
      !open.lineBreakBefore &&
      open.match !== undefined
    ) {
      const after = tokens[open.match + 1];
      const isArrowParameters =
        after?.kind === SyntaxKind.EqualsGreaterThanToken || after?.kind === SyntaxKind.ColonToken;
      if (!isArrowParameters || name !== "effect") {
        args = { start: open.end, end: tokens[open.match]?.start ?? open.end };
        nextIndex = open.match + 1;
      }
    }
    const next = tokens[nextIndex];
    if (next === undefined || next.lineBreakBefore) continue;

    const base = {
      keyword: { start: keyword.start, end: keyword.end, name },
      args,
      start: keyword.start,
      end: tokens[nextIndex - 1]?.end ?? keyword.end,
      next: next.start,
    };
    const marker = classify(tokens, nextIndex, base);
    if (marker === undefined) continue;
    candidates.push(marker);
    if (args !== undefined) argumentsEnd = args.end;
  }
  return candidates;
}

/** Determines what a marker applies to from the tokens after it. */
function classify(tokens: readonly Token[], index: number, base: MarkerBase): Marker | undefined {
  const next = tokens[index];
  if (next === undefined) return undefined;
  const closeOf = (token: Token) =>
    token.match === undefined ? undefined : tokens[token.match]?.end;

  switch (base.keyword.name) {
    case "effect":
    case "gen": {
      if (base.keyword.name === "gen" && base.args === undefined) return undefined;
      if (next.kind === SyntaxKind.OpenBraceToken) {
        const close = closeOf(next);
        return close === undefined
          ? undefined
          : { ...base, kind: "block", open: next.start, close };
      }
      const startsFunction =
        next.kind === SyntaxKind.Identifier ||
        (next.kind >= SyntaxKind.FirstKeyword && next.kind <= SyntaxKind.LastKeyword) ||
        next.kind === SyntaxKind.OpenParenToken ||
        next.kind === SyntaxKind.LessThanToken;
      return startsFunction ? { ...base, kind: "function" } : undefined;
    }
    case "error":
    case "service": {
      const brace = tokens[index + 1];
      if (next.kind !== SyntaxKind.Identifier || brace?.kind !== SyntaxKind.OpenBraceToken) {
        return undefined;
      }
      const close = closeOf(brace);
      return close === undefined
        ? undefined
        : { ...base, kind: "declaration", name: next, open: brace.start, close };
    }
    case "layer": {
      if (base.args === undefined || next.kind !== SyntaxKind.Identifier) return undefined;
      const after = tokens[index + 1];
      const hasParameters = after?.kind === SyntaxKind.OpenParenToken;
      const brace = hasParameters && after.match !== undefined ? tokens[after.match + 1] : after;
      if (brace?.kind !== SyntaxKind.OpenBraceToken) return undefined;
      return { ...base, kind: "layer", name: next, hasParameters };
    }
  }
}

/** Tokens after which `/` is a division rather than the start of a regex. */
const OPERAND_END_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.Identifier,
  SyntaxKind.NumericLiteral,
  SyntaxKind.BigIntLiteral,
  SyntaxKind.StringLiteral,
  SyntaxKind.RegularExpressionLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateTail,
  SyntaxKind.CloseParenToken,
  SyntaxKind.CloseBracketToken,
  SyntaxKind.CloseBraceToken,
  SyntaxKind.ExclamationToken,
  SyntaxKind.ThisKeyword,
  SyntaxKind.TrueKeyword,
  SyntaxKind.FalseKeyword,
  SyntaxKind.NullKeyword,
]);

/** Maps each node with a marker to the marker. */
function matchMarkers(
  source: string,
  { sourceFile, toSource }: Parsed,
  markers: readonly Marker[],
): Map<Node, Marker> {
  const byAnchor = new Map<string, Marker>();
  for (const marker of markers) byAnchor.set(`${marker.kind}:${anchorOf(marker)}`, marker);

  const result = new Map<Node, Marker>();
  // Source ranges of nodes that the parser recovered from errors in.
  const errors: Range[] = [];
  const visit = (node: Node): void => {
    if ((node.flags & NodeFlags.ThisNodeHasError) !== 0) {
      errors.push({ start: toSource(node.pos), end: toSource(node.end) });
    }
    for (const anchor of nodeAnchors(sourceFile, node)) {
      const marker = byAnchor.get(`${anchor.kind}:${toSource(anchor.position)}`);
      if (marker !== undefined) result.set(node, marker);
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);

  // A marker where the code before it fails to parse is not a marker: for
  // example, `effect(x) { ... }` in a class body is a method named `effect`,
  // and the parser recovers by ending the class early.
  for (const [node, marker] of result) {
    // The last character of code before the marker.
    const before = source.slice(0, marker.start).trimEnd().length - 1;
    if (errors.some(({ start, end }) => start <= before && end > before)) result.delete(node);
  }
  return result;
}

/** The source position by which a marker is matched to a node. */
function anchorOf(marker: Marker): number {
  switch (marker.kind) {
    case "function":
      return marker.next;
    case "block":
      return marker.open;
    case "declaration":
    case "layer":
      return marker.name.start;
  }
}

/** The kinds and parse positions of markers that `node` can carry. */
function nodeAnchors(
  sourceFile: SourceFile,
  node: Node,
): { kind: Marker["kind"]; position: number }[] {
  const startOf = (child: Node) => child.getStart(sourceFile);
  const asyncModifier = modifiers(node).find((m) => m.kind === SyntaxKind.AsyncKeyword);

  if (isArrowFunction(node)) {
    return isBlockShape(node)
      ? [{ kind: "block", position: startOf(node.body) }]
      : [{ kind: "function", position: startOf(node) }];
  }
  if (isTypeAliasDeclaration(node) && isTypeLiteralNode(node.type)) {
    return [{ kind: "declaration", position: startOf(node.name) }];
  }
  if (isMethodDeclaration(node)) {
    return [{ kind: "function", position: startOf(asyncModifier ?? node.name) }];
  }
  if (isFunctionDeclaration(node) || isFunctionExpression(node)) {
    const keyword = node
      .getChildren(sourceFile)
      .find((child) => child.kind === SyntaxKind.FunctionKeyword);
    const anchors: { kind: Marker["kind"]; position: number }[] = [];
    const first = asyncModifier ?? keyword;
    if (first !== undefined) anchors.push({ kind: "function", position: startOf(first) });
    // A layer parses as a function declaration and is matched by its name.
    if (isFunctionDeclaration(node) && node.name !== undefined) {
      anchors.push({ kind: "layer", position: startOf(node.name) });
    }
    return anchors;
  }
  return [];
}

/** Whether `node` has the shape that `prepare` gives to a block. */
function isBlockShape(node: Node): node is Node & { body: Node } {
  return (
    isArrowFunction(node) &&
    isBlock(node.body) &&
    node.parameters.length === 0 &&
    isParenthesizedExpression(node.parent)
  );
}

function generate(
  source: string,
  edits: readonly Edit[],
  diagnostics: ContentMapperDiagnostic[],
  imports: readonly string[],
): TransformResult {
  const sorted = edits.toSorted((a, b) => a.start - b.start || a.seq - b.seq);
  const builder = new MappedCodeBuilder(source);
  let cursor = 0;

  for (const { start, end, pieces } of sorted) {
    if (start > cursor) builder.appendVerbatim(cursor, start);
    for (const piece of pieces) {
      if (typeof piece === "string") builder.append(piece);
      else if ("copy" in piece) builder.appendVerbatim(piece.copy.start, piece.copy.end);
      else builder.appendAtom(piece.atom, piece.to.start, piece.to.end);
    }
    cursor = Math.max(cursor, end);
  }
  if (source.length > cursor) builder.appendVerbatim(cursor, source.length);
  if (imports.length > 0) builder.append(`\nimport { ${imports.join(", ")} } from "effect";\n`);

  return { ...builder.build(".ts"), diagnostics };
}
