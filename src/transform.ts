import { type ArrowFunction, type Node, type SourceFile, SyntaxKind } from "typescript/ast";
import {
  isArrowFunction,
  isBlock,
  isFunctionDeclaration,
  isFunctionExpression,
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

/** Language errors that the translator detects without type information. */
export const EtsError = {
  UnwrapOutsideGenerator: {
    code: 1001,
    messageText: "`!` can only be used in an effect function or a `gen` block.",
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

/** `effect` before a function. */
interface EffectMarker extends Range {
  readonly kind: "effect";
  /** Start of the function's first token. */
  readonly next: number;
}

/** `gen M` before a block: `gen M { ... }`. `start` and `end` span `gen`. */
interface GenMarker extends Range {
  readonly kind: "gen";
  /** The module expression `M`. */
  readonly module: Range;
  /** Position of the opening brace. */
  readonly open: number;
  /** Position after the closing brace. */
  readonly close: number;
}

/**
 * A declaration `error X { ... }` or `service X { ... }`; `start` and `end`
 * span the keyword.
 */
interface DeclarationMarker extends Range {
  readonly kind: "declaration";
  readonly keyword: "error" | "service";
  readonly name: Range;
  /** Position of the opening brace. */
  readonly open: number;
  /** Position after the closing brace. */
  readonly close: number;
}

type Marker = EffectMarker | GenMarker | DeclarationMarker;

/** Generated text: synthesized, a copy of a source range, or text mapped to a source range. */
type Piece = string | { readonly copy: Range } | { readonly atom: string; readonly to: Range };

interface Edit extends Range {
  /** Replaces the source range; an insertion when `start === end`. */
  readonly pieces: readonly Piece[];
  /** Emission order; breaks ties between edits at the same position. */
  readonly seq: number;
}

/** The generator that `!`, `throw` and `return` refer to. */
type Context = { readonly kind: "effect" } | { readonly kind: "gen"; readonly module: Range };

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
    return { parsed, matched: matchMarkers(parsed, markers), retained };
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
 * Rewrites markers into plain TypeScript that the parser accepts, so that
 * positions in the parse tree can be converted back to source positions:
 *
 * - `effect` is replaced with spaces of equal length;
 * - `gen M {` becomes `(()=>  {`, padded with spaces to the same length, and
 *   `)` is inserted after the block, so the block parses as a parenthesized
 *   arrow function body that allows `return` and member access after it;
 * - `error X {` and `service X {` become `type X={`, padded with spaces to the
 *   same length, so the body parses as a type literal.
 */
function prepare(source: string, markers: readonly Marker[]) {
  const edits: { start: number; end: number; text: string }[] = [];
  for (const marker of markers) {
    if (marker.kind === "effect") {
      edits.push({ ...marker, text: " ".repeat(marker.end - marker.start) });
    } else if (marker.kind === "declaration") {
      // `type` is shorter than both keywords, which leaves room for `=`.
      const text = `type${source.slice(marker.end, marker.name.end)}=`;
      edits.push({
        start: marker.start,
        end: marker.open,
        text: text.padEnd(marker.open - marker.start),
      });
    } else {
      edits.push({
        start: marker.start,
        end: marker.open,
        text: "(()=>".padEnd(marker.open - marker.start),
      });
      edits.push({ start: marker.close, end: marker.close, text: ")" });
    }
  }
  edits.sort((a, b) => a.start - b.start);

  // Parse positions of inserted characters, in order.
  const inserted: number[] = [];
  let text = "";
  let cursor = 0;
  for (const { start, end, text: replacement } of edits) {
    text += source.slice(cursor, start);
    if (start === end) inserted.push(text.length);
    text += replacement;
    cursor = end;
  }
  text += source.slice(cursor);

  const toSource = (position: number) =>
    position - inserted.filter((insertion) => insertion < position).length;
  return { text, toSource };
}

function translate(
  source: string,
  { sourceFile, toSource }: Parsed,
  markers: ReadonlyMap<Node, Marker>,
): TransformResult {
  const edits: Edit[] = [];
  const diagnostics: ContentMapperDiagnostic[] = [];
  const edit = (start: number, end: number, ...pieces: Piece[]) => {
    edits.push({ start, end, pieces, seq: edits.length });
  };
  const report = (error: EtsError, { start, end }: Range) => {
    diagnostics.push({ ...error, start, length: end - start });
  };
  const startOf = (node: Node) => toSource(node.getStart(sourceFile));
  const endOf = (node: Node) => toSource(node.end);

  const visit = (node: Node, context: Context | undefined): void => {
    const marker = markers.get(node);
    if (marker?.kind === "gen" && isArrowFunction(node)) {
      visitGenBlock(node, marker);
      return;
    }
    if (marker?.kind === "declaration") {
      visitDeclaration(marker);
      return;
    }
    if (FUNCTION_KINDS.has(node.kind)) {
      visitFunction(node, marker);
      return;
    }
    if (SCOPE_KINDS.has(node.kind)) {
      node.forEachChild((child) => visit(child, undefined));
      return;
    }
    if (isParenthesizedExpression(node) && markers.get(node.expression)?.kind === "gen") {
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
    if (isThrowStatement(node) && context !== undefined) {
      const keyword = { start: startOf(node), end: startOf(node) + "throw".length };
      const fail: Piece[] =
        context.kind === "effect"
          ? [`${EFFECT}.fail(`]
          : // Mapped so that a module without `fail` is reported at `throw`.
            [{ copy: context.module }, ".", { atom: "fail", to: keyword }, "("];
      edit(keyword.start, startOf(node.expression), "return yield* ", ...fail);
      visit(node.expression, context);
      edit(endOf(node.expression), endOf(node.expression), ")");
      return;
    }
    node.forEachChild((child) => visit(child, context));
  };

  const visitFunction = (node: Node, marker: Marker | undefined): void => {
    const body = (node as { body?: Node }).body;
    // Parameters, type parameters, the return type and the body of an ordinary
    // function never run inside the enclosing generator.
    if (marker === undefined || body === undefined) {
      node.forEachChild((child) => visit(child, undefined));
      return;
    }

    edit(marker.start, (marker as EffectMarker).next);
    if (modifiers(node).some((m) => m.kind === SyntaxKind.AsyncKeyword)) {
      report(EtsError.AsyncEffectFunction, marker);
    }
    if ((node as { asteriskToken?: Node }).asteriskToken !== undefined) {
      report(EtsError.GeneratorEffectFunction, marker);
    }

    node.forEachChild((child) => {
      if (child !== body) visit(child, undefined);
    });

    const context: Context = { kind: "effect" };
    if (isBlock(body)) {
      const open = startOf(body) + 1;
      edit(open, open, ` return ${EFFECT}.gen(function* () {`);
      visit(body, context);
      edit(endOf(body) - 1, endOf(body) - 1, "}); ");
    } else {
      const start = startOf(body);
      edit(start, start, `${EFFECT}.gen(function* () { return `);
      visit(body, context);
      edit(endOf(body), endOf(body), " })");
    }
  };

  /** `gen M { ... }` becomes `M.gen(function* () { ... })`. */
  const visitGenBlock = ({ body }: ArrowFunction, marker: GenMarker): void => {
    // Mapped so that a module without `gen` is reported at `gen`.
    // Whitespace before `{` is kept, so line numbers do not change.
    edit(
      marker.start,
      marker.module.end,
      { copy: marker.module },
      ".",
      { atom: "gen", to: marker },
      "(function* ()",
    );
    visit(body, { kind: "gen", module: marker.module });
    edit(marker.close, marker.close, ")");
  };

  /**
   * `error X { ... }` becomes `class X extends Data.TaggedError("X")<{ ... }> {}`;
   * `service X { ... }` becomes `class X extends Context.Service<X, { ... }>()("X") {}`.
   * The body is a type and is copied as is.
   */
  const visitDeclaration = ({ keyword, start, name, close }: DeclarationMarker): void => {
    const tag = JSON.stringify(source.slice(name.start, name.end));
    edit(start, name.start, "class ");
    if (keyword === "error") {
      edit(name.end, name.end, ` extends ${DATA}.TaggedError(${tag})<`);
      edit(close, close, "> {}");
    } else {
      edit(name.end, name.end, ` extends ${CONTEXT}.Service<`, { copy: name }, ", ");
      edit(close, close, `>()(${tag}) {}`);
    }
  };

  visit(sourceFile, undefined);
  const used = [...markers.values()];
  const imports = [
    used.some((marker) => marker.kind === "effect") && `Effect as ${EFFECT}`,
    used.some((marker) => marker.kind === "declaration" && marker.keyword === "error") &&
      `Data as ${DATA}`,
    used.some((marker) => marker.kind === "declaration" && marker.keyword === "service") &&
      `Context as ${CONTEXT}`,
  ].filter((name) => name !== false);
  return generate(source, edits, diagnostics, imports);
}

function modifiers(node: Node): readonly Node[] {
  return (node as { modifiers?: readonly Node[] }).modifiers ?? [];
}

interface Token extends Range {
  readonly kind: SyntaxKind;
  readonly value: string;
  readonly lineBreakBefore: boolean;
}

/**
 * Finds candidate markers:
 *
 * - `effect` followed by a token that can start a function: `function`,
 *   `async`, an arrow parameter name, `(` or `<`;
 * - `gen` followed by an identifier or a dotted name and `{`;
 * - `error` or `service` followed by an identifier and `{`.
 *
 * Like `async`, a marker must be on the same line as the token after it:
 * otherwise automatic semicolon insertion makes it a separate statement.
 *
 * All of them are contextual keywords, so candidates are verified
 * against the parse tree. The scanner only needs to tokenize template literals
 * and regular expressions correctly.
 */
function findMarkerCandidates(source: string): Marker[] {
  const scanner = createScanner(true, undefined, source);
  const candidates: Marker[] = [];
  // The marker that owns each open brace, if any.
  const braces: (GenMarker | DeclarationMarker | undefined)[] = [];
  // Brace depth at each open `${` of a template literal.
  const templateDepths: number[] = [];
  const tokens: Token[] = [];

  for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) {
    if (kind === SyntaxKind.CloseBraceToken && templateDepths.at(-1) === braces.length) {
      templateDepths.pop();
      kind = scanner.reScanTemplateToken(false);
    }
    if (
      (kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) &&
      !OPERAND_END_KINDS.has(tokens.at(-1)?.kind ?? SyntaxKind.Unknown)
    ) {
      kind = scanner.reScanSlashToken();
    }
    const token: Token = {
      kind,
      start: scanner.getTokenStart(),
      end: scanner.getTokenEnd(),
      value: scanner.getTokenValue(),
      lineBreakBefore: scanner.hasPrecedingLineBreak(),
    };

    if (kind === SyntaxKind.TemplateHead || kind === SyntaxKind.TemplateMiddle) {
      templateDepths.push(braces.length);
    } else if (kind === SyntaxKind.OpenBraceToken) {
      const owner =
        genMarkerBefore(tokens, token.start) ?? declarationMarkerBefore(tokens, token.start);
      if (owner !== undefined) candidates.push(owner);
      braces.push(owner);
    } else if (kind === SyntaxKind.CloseBraceToken) {
      const owner = braces.pop();
      if (owner !== undefined) (owner as { close: number }).close = token.end;
    }

    const previous = tokens.at(-1);
    if (
      previous?.kind === SyntaxKind.Identifier &&
      previous.value === "effect" &&
      !token.lineBreakBefore &&
      (kind === SyntaxKind.Identifier ||
        (kind >= SyntaxKind.FirstKeyword && kind <= SyntaxKind.LastKeyword) ||
        kind === SyntaxKind.OpenParenToken ||
        kind === SyntaxKind.LessThanToken)
    ) {
      candidates.push({
        kind: "effect",
        start: previous.start,
        end: previous.end,
        next: token.start,
      });
    }
    tokens.push(token);
  }
  // A block without a closing brace cannot be translated.
  return candidates.filter((marker) => marker.kind === "effect" || marker.close > marker.open);
}

/** Matches `gen Name {` or `gen Name.Name {` ending right before `open`. */
function genMarkerBefore(tokens: readonly Token[], open: number): GenMarker | undefined {
  let index = tokens.length - 1;
  const last = tokens[index];
  if (last?.kind !== SyntaxKind.Identifier) return undefined;
  while (tokens[index - 1]?.kind === SyntaxKind.DotToken) {
    if (tokens[index - 2]?.kind !== SyntaxKind.Identifier) return undefined;
    index -= 2;
  }
  const first = tokens[index];
  const gen = tokens[index - 1];
  if (
    first === undefined ||
    first.lineBreakBefore ||
    gen?.kind !== SyntaxKind.Identifier ||
    gen.value !== "gen"
  ) {
    return undefined;
  }
  return {
    kind: "gen",
    start: gen.start,
    end: gen.end,
    module: { start: first.start, end: last.end },
    open,
    close: -1,
  };
}

/** Matches `error Name {` or `service Name {` ending right before `open`. */
function declarationMarkerBefore(
  tokens: readonly Token[],
  open: number,
): DeclarationMarker | undefined {
  const name = tokens.at(-1);
  const keyword = tokens.at(-2);
  if (
    name?.kind !== SyntaxKind.Identifier ||
    name.lineBreakBefore ||
    keyword?.kind !== SyntaxKind.Identifier ||
    (keyword.value !== "error" && keyword.value !== "service")
  ) {
    return undefined;
  }
  return {
    kind: "declaration",
    keyword: keyword.value,
    start: keyword.start,
    end: keyword.end,
    name: { start: name.start, end: name.end },
    open,
    close: -1,
  };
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

/** Maps each effect function and `gen` block to its marker. */
function matchMarkers(
  { sourceFile, toSource }: Parsed,
  markers: readonly Marker[],
): Map<Node, Marker> {
  const byPosition = new Map<number, Marker>();
  for (const marker of markers) {
    byPosition.set(marker.kind === "effect" ? marker.next : marker.open, marker);
  }

  const result = new Map<Node, Marker>();
  const visit = (node: Node): void => {
    const position = markerPosition(sourceFile, node);
    const marker = position === undefined ? undefined : byPosition.get(toSource(position));
    if (marker !== undefined && marker.kind === markerKind(node)) {
      result.set(node, marker);
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return result;
}

/** The kind of marker that `node` can carry. */
function markerKind(node: Node): Marker["kind"] {
  if (isGenBlock(node)) return "gen";
  if (isTypeAliasDeclaration(node)) return "declaration";
  return "effect";
}

/** Whether `node` has the shape that `prepare` gives to a `gen` block. */
function isGenBlock(node: Node): boolean {
  return (
    isArrowFunction(node) &&
    isBlock(node.body) &&
    node.parameters.length === 0 &&
    isParenthesizedExpression(node.parent)
  );
}

/**
 * Where a marker of `node` is anchored: the first token of a function for an
 * `effect` marker, the opening brace for a `gen` marker.
 */
function markerPosition(sourceFile: SourceFile, node: Node): number | undefined {
  if (isFunctionDeclaration(node) || isFunctionExpression(node)) {
    const async = modifiers(node).find((m) => m.kind === SyntaxKind.AsyncKeyword);
    const keyword = node
      .getChildren(sourceFile)
      .find((child) => child.kind === SyntaxKind.FunctionKeyword);
    return (async ?? keyword)?.getStart(sourceFile);
  }
  if (isArrowFunction(node)) {
    return isGenBlock(node) ? node.body.getStart(sourceFile) : node.getStart(sourceFile);
  }
  if (isTypeAliasDeclaration(node) && isTypeLiteralNode(node.type)) {
    return node.type.getStart(sourceFile);
  }
  return undefined;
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
