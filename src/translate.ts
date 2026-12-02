import { type Node, NodeFlags, type SourceFile, SyntaxKind } from "typescript/ast";
import {
  isArrowFunction,
  isAwaitExpression,
  isBlock,
  isBreakStatement,
  isContinueStatement,
  isLabeledStatement,
  isReturnStatement,
  isSourceFile,
  isSwitchStatement,
  isCallExpression,
  isExpressionStatement,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isNamedImports,
  isNamespaceImport,
  isNewExpression,
  isPropertyAccessExpression,
  isStringLiteral,
  isVoidExpression,
  isFunctionExpression,
  isMethodDeclaration,
  isNonNullExpression,
  isParenthesizedExpression,
  isThrowStatement,
  isTypeAliasDeclaration,
  isTypeLiteralNode,
  isUnionTypeNode,
} from "typescript/ast/is";
import type { API } from "typescript/async";
import type { Features } from "./features.ts";
import { type Range, type Token, tokenize } from "./tokens.ts";
import {
  type ContentMapperDiagnostic,
  MappedCodeBuilder,
  SpanMapFeature,
  type TransformResult,
} from "ts-content-mapper";

/** Mapping features for source text that the formatter must not change. */
const NOT_FORMATTED = SpanMapFeature.All & ~SpanMapFeature.Formatting;

/** Names under which generated code imports modules of `effect`. */
const EFFECT = "__tsp_Effect";
const DATA = "__tsp_Data";
const CONTEXT = "__tsp_Context";
const LAYER = "__tsp_Layer";
const CAUSE = "__tsp_Cause";
const PREDICATE = "__tsp_Predicate";
const TRY = "__tsp_try";

/** Built-in functions that throw on invalid input: called as `name(...)`. */
const THROWING_CALLS = new Set([
  "atob",
  "btoa",
  "decodeURI",
  "decodeURIComponent",
  "structuredClone",
  "BigInt",
  "JSON.parse",
]);

/** Built-in constructors that throw on invalid input: called as `new Name(...)`. */
const THROWING_CONSTRUCTORS = new Set(["URL", "RegExp"]);

/** Language errors that the translator detects without type information. */
export const LanguageError = {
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
  CatchOutsideEffect: {
    code: 1004,
    messageText:
      "`catch` after `!` can only be used in an effect function, an effect block or a layer.",
  },
  UnreachableCatch: {
    code: 1005,
    messageText:
      "This `catch` is unreachable: a previous `catch` without a type catches every error.",
  },
  UnusedTry: {
    code: 1006,
    messageText: "`try` creates an effect that does not run here. Add `!` to run it: `try x!`.",
  },
  CatchWithoutUnwrap: {
    code: 1007,
    messageText: "`catch` must follow `!`, as in `x! catch` or `try x! catch`.",
  },
  ThrowingCall: {
    code: 1008,
    messageText: "This call may throw. Wrap it in `try`.",
  },
  DeferOutsideBlock: {
    code: 3001,
    messageText: "`defer` must be a statement directly in a block.",
  },
  DeferAtTopLevel: {
    code: 3002,
    messageText: "`defer` cannot be used at the top level of a module.",
  },
  DeferExit: {
    code: 3003,
    messageText: "`return`, `break` and `continue` cannot leave deferred code.",
  },
  DeferInGenBlock: {
    code: 3004,
    messageText: "`defer` cannot be used in a `gen(M)` block.",
  },
  DeferJump: {
    code: 3005,
    messageText: "`break` and `continue` cannot leave a block with `defer` in an effect function.",
  },
} as const satisfies Record<string, { code: number; messageText: string }>;

type LanguageError = (typeof LanguageError)[keyof typeof LanguageError];

/** Translates `.tsp` source with the given features; see {@link createTranslator}. */
export type Translator = (source: string, features: Features) => Promise<TransformResult>;

export type { Range };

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

/**
 * `catch (e: T) { ... }` or `catch { ... }` right after `x!` or after another
 * such clause. `start` and `end` span `catch`.
 */
interface CatchMarker extends Range {
  readonly kind: "catch";
  readonly hasParameters: boolean;
  /** Position of the opening brace. */
  readonly open: number;
  /** Position after the closing brace. */
  readonly close: number;
}

/** `try` before an expression; `start` and `end` span `try`. */
interface TryMarker extends Range {
  readonly kind: "try";
}

/** `defer` before an expression statement or a block; `start` and `end` span `defer`. */
interface DeferMarker extends Range {
  readonly kind: "defer";
  /** Start of the deferred statement. */
  readonly next: number;
}

export type Marker =
  | FunctionMarker
  | BlockMarker
  | DeclarationMarker
  | LayerMarker
  | CatchMarker
  | TryMarker
  | DeferMarker;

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
  | {
      readonly kind: "effect";
      /**
       * Number of enclosing blocks with `defer` that are not function bodies:
       * their remaining statements run in a nested effect, and `return`
       * returns `{ value }` from it.
       */
      readonly deferDepth?: number;
    }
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
 * Creates a translator from `.tsp` source with the syntax of the given
 * features to TypeScript.
 *
 * Translation never adds or removes line breaks before the end of the source,
 * so line numbers in stack traces match the source even without source maps.
 * The translation is purely syntactic; `api` is only used to parse source text.
 * Source text is copied as is and mapped back to the source; generated glue
 * code is unmapped.
 */
export function createTranslator(api: API): Translator {
  return (source, features) =>
    withMarkers(api, source, features, (parsed, matched) =>
      translate(source, parsed, matched, features),
    );
}

/** A construct with a marker and where the node it applies to lies in the source. */
export interface MarkerTarget {
  readonly marker: Marker;
  /** Kind of the node: a function, an arrow function, a method or another construct. */
  readonly node: SyntaxKind;
  /** Start of the function or method name, if it has one. */
  readonly name: number | undefined;
  /** Arrow functions: position after `(` of the parameter list, if it has parentheses. */
  readonly parametersOpen: number | undefined;
  /** Arrow functions: the parameters. */
  readonly parameters: readonly Range[];
}

/** TS Plus constructs of a source text. */
export interface Constructs {
  readonly markers: readonly MarkerTarget[];
  /** Starts of `void` expressions, including `try` markers, in source order. */
  readonly voids: readonly number[];
}

/** Finds the TS Plus constructs of `source`; the formatter builds on it. */
export function findConstructs(api: API, source: string, features: Features): Promise<Constructs> {
  return withMarkers(api, source, features, ({ sourceFile, toSource }, matched) => {
    const startOf = (node: Node) => toSource(node.getStart(sourceFile));
    const markers: MarkerTarget[] = [];
    for (const [node, marker] of matched) {
      const name =
        (isFunctionDeclaration(node) || isFunctionExpression(node) || isMethodDeclaration(node)) &&
        node.name !== undefined
          ? startOf(node.name)
          : undefined;
      const open = isArrowFunction(node)
        ? node.getChildren(sourceFile).find((child) => child.kind === SyntaxKind.OpenParenToken)
        : undefined;
      markers.push({
        marker,
        node: node.kind,
        name,
        parametersOpen: open === undefined ? undefined : toSource(open.end),
        parameters: isArrowFunction(node)
          ? node.parameters.map((parameter) => ({
              start: startOf(parameter),
              end: toSource(parameter.end),
            }))
          : [],
      });
    }
    const voids: number[] = [];
    const visit = (node: Node): void => {
      if (isVoidExpression(node)) voids.push(startOf(node));
      node.forEachChild(visit);
    };
    visit(sourceFile);
    return { markers, voids: voids.sort((a, b) => a - b) };
  });
}

/** Parses `source` with its markers and passes the markers that apply to nodes to `use`. */
async function withMarkers<T>(
  api: API,
  source: string,
  features: Features,
  use: (parsed: Parsed, matched: Map<Node, Marker>) => T,
): Promise<T> {
  const parse = async (markers: readonly Marker[]) => {
    const prepared = prepare(source, markers);
    const retained = await api.createSourceFile("/tsplus/source.ts", prepared.text);
    const parsed = { sourceFile: retained.sourceFile, toSource: prepared.toSource };
    return { parsed, matched: matchMarkers(source, parsed, markers), retained };
  };

  const candidates = findMarkerCandidates(source, features);
  let result = await parse(candidates);
  await using _first = result.retained;

  // Some candidates were ordinary code, such as an identifier named `effect`; restore them.
  await using _second =
    result.matched.size < candidates.length
      ? (result = await parse([...result.matched.values()])).retained
      : undefined;

  return use(result.parsed, result.matched);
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
 *   has no parameters, so the body parses as a function body;
 * - `x! catch (e: T) { ... }` becomes `x!((e: T)=>{ ... })`, a call that binds
 *   to `x!` and whose argument is the handler;
 * - `try x` becomes `void x`, a unary operator with the precedence of `await`;
 * - `defer` is replaced with spaces, so the deferred code parses as a statement.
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
      case "try":
        edits.push({ ...marker, text: "void" });
        break;
      case "defer":
        edits.push({ ...marker, text: " ".repeat(marker.end - marker.start) });
        break;
      case "catch":
        edits.push({ ...marker, text: marker.hasParameters ? "(" : "(()" });
        edits.push({ start: marker.open, end: marker.open, text: "=>" });
        edits.push({ start: marker.close, end: marker.close, text: ")" });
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
  features: Features,
): TransformResult {
  const edits: Edit[] = [];
  const diagnostics: ContentMapperDiagnostic[] = [];
  const imports = new Set<string>();
  const edit = (start: number, end: number, ...pieces: Piece[]) => {
    edits.push({ start, end, pieces, seq: edits.length });
  };
  const report = (
    error: LanguageError,
    { start, end }: Range,
    messageText: string = error.messageText,
  ) => {
    diagnostics.push({ code: error.code, messageText, start, length: end - start });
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
    if (isBlock(node) && node.statements.some((statement) => isDeferred(statement))) {
      visitBlockWithDefers(node, context);
      return;
    }
    if (marker?.kind === "defer") {
      // Not a statement of a block: it runs at once.
      report(
        isSourceFile(node.parent) ? LanguageError.DeferAtTopLevel : LanguageError.DeferOutsideBlock,
        marker,
      );
      edit(marker.start, marker.end);
      node.forEachChild((child) => visit(child, context));
      return;
    }
    if (isReturnStatement(node) && context?.kind === "effect" && (context.deferDepth ?? 0) > 0) {
      visitDeferredReturn(node, context);
      return;
    }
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
    if (marker?.kind === "try" && isVoidExpression(node)) {
      visitTry(node, marker, context);
      return;
    }
    if (isCallExpression(node) && catchClauseOf(node) !== undefined) {
      visitCatch(node, context);
      return;
    }
    if (context?.kind === "effect" && (isCallExpression(node) || isNewExpression(node))) {
      checkThrowingCall(node);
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
    if (features.has("effect") && isNonNullExpression(node)) {
      const bang = { start: endOf(node) - 1, end: endOf(node) };
      if (context === undefined) {
        report(LanguageError.UnwrapOutsideGenerator, bang);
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

  type CatchClause = NonNullable<ReturnType<typeof catchClauseOf>>;

  /** The handler of a call that `prepare` made from a `catch` clause. */
  const catchClauseOf = (node: Node) => {
    if (!isCallExpression(node) || node.arguments.length !== 1) return undefined;
    const [handler] = node.arguments;
    const marker = handler === undefined ? undefined : markers.get(handler);
    return marker?.kind === "catch" && handler !== undefined && isArrowFunction(handler)
      ? { handler, marker, call: node }
      : undefined;
  };

  /**
   * `x! catch (e: A) { ... } catch (e) { ... }` becomes
   * `(yield* x.pipe(Effect.catchIf((error): error is A => error instanceof A,
   * (e) => Effect.gen(...), (e) => Effect.gen(...))))`. Clauses are
   * alternatives: an error thrown by a handler is not caught by later clauses.
   */
  /** Splits `x catch ... catch ...` into `x` and its clauses, in source order. */
  const catchChainOf = (node: Node) => {
    const clauses: CatchClause[] = [];
    let base = node;
    for (let clause = catchClauseOf(base); clause !== undefined; clause = catchClauseOf(base)) {
      clauses.unshift(clause);
      base = clause.call.expression;
    }
    return { base, clauses };
  };

  const visitCatch = (node: Node, context: Context | undefined): void => {
    const { base, clauses } = catchChainOf(node);
    const [first] = clauses;
    if (first === undefined) return;
    if (!isNonNullExpression(base)) {
      report(LanguageError.CatchWithoutUnwrap, first.marker);
      visit(base, context);
      dropClauses(base, node);
      return;
    }
    if (context?.kind !== "effect") report(LanguageError.CatchOutsideEffect, first.marker);

    const bang = { start: endOf(base) - 1, end: endOf(base) };
    edit(startOf(base), startOf(base), "(yield* ");
    visit(base.expression, context);
    edit(bang.start, bang.end, ".pipe(");
    emitCatchClauses(clauses);
  };

  /**
   * `try x` becomes `__tsp_try(() => x)`, an effect that runs `x` and turns an
   * exception or a rejected promise into an `UnknownError` failure. A `!` at
   * the end runs it: `try x!` becomes `(yield* __tsp_try(() => x))`, and
   * clauses after the `!` handle the failure.
   */
  const visitTry = (
    node: Node & { expression: Node },
    marker: TryMarker,
    context: Context | undefined,
  ): void => {
    const { base: unwrapped, clauses } = catchChainOf(node.expression);
    const [first] = clauses;
    usesTry = true;

    if (first !== undefined && !isNonNullExpression(unwrapped)) {
      report(LanguageError.CatchWithoutUnwrap, first.marker);
      edit(marker.start, marker.end, `${TRY}(() =>`);
      visit(unwrapped, undefined);
      dropClauses(unwrapped, node.expression);
      edit(endOf(node.expression), endOf(node.expression), ")");
      return;
    }
    if (!isNonNullExpression(unwrapped)) {
      if (isExpressionStatement(node.parent)) report(LanguageError.UnusedTry, marker);
      // Whitespace after `try` is kept, so line numbers do not change.
      edit(marker.start, marker.end, `${TRY}(() =>`);
      // The operand runs inside a thunk, where `!` is not available.
      visit(node.expression, undefined);
      edit(endOf(node.expression), endOf(node.expression), ")");
      return;
    }

    const bang = { start: endOf(unwrapped) - 1, end: endOf(unwrapped) };
    if (context?.kind !== "effect") report(LanguageError.UnwrapOutsideGenerator, bang);
    edit(marker.start, marker.end, `(yield* ${TRY}(() =>`);
    visit(unwrapped.expression, undefined);
    if (first === undefined) {
      edit(bang.start, bang.end, "))");
      return;
    }
    edit(bang.start, bang.end, ").pipe(");
    emitCatchClauses(clauses);
  };

  /** Removes reported clauses after `base`, so that only the language error remains. */
  const dropClauses = (base: Node, chain: Node): void => {
    edit(endOf(base), endOf(chain), lineBreaksIn(endOf(base), endOf(chain)));
  };

  /** Emits `catch` clauses after `.pipe(` and closes the unwrapped expression. */
  const emitCatchClauses = (clauses: readonly CatchClause[]): void => {
    const effect = effectModule();
    // Parentheses to close after the last clause.
    let open = 2;
    clauses.forEach(({ handler, marker }, index) => {
      const parameter = handler.parameters[0];
      const name: Piece =
        parameter === undefined ? "__tsp_error" : { copy: rangeOf(parameter.name) };
      const type = parameter?.type;
      const previousIsTyped =
        index > 0 && clauses[index - 1]?.handler.parameters[0]?.type !== undefined;
      if (index > 0 && !previousIsTyped) report(LanguageError.UnreachableCatch, marker);

      const handlerStart: Piece[] = ["(", name, ") => ", effect, ".gen(function* () "];
      let header: Piece[];
      if (type !== undefined) {
        const members = isUnionTypeNode(type) ? [...type.types] : [type];
        const checks = members.flatMap((member, memberIndex): Piece[] => [
          memberIndex === 0 ? "" : " || ",
          "__tsp_error instanceof ",
          { copy: rangeOf(member) },
        ]);
        header = [
          effect,
          ".catchIf((__tsp_error): __tsp_error is ",
          { copy: rangeOf(type) },
          " => ",
          ...checks,
          ", ",
          ...handlerStart,
        ];
        open++;
      } else if (index === 0) {
        header = [effect, ".catch(", ...handlerStart];
        open++;
      } else {
        // The `orElse` of the previous `catchIf`.
        header = handlerStart;
      }
      edit(marker.start, marker.open, ...header, lineBreaksIn(marker.start, marker.open));
      visit(handler.body, { kind: "effect" });

      const next = clauses[index + 1];
      const nextIsTyped = next?.handler.parameters[0]?.type !== undefined;
      const suffix: Piece[] =
        next === undefined
          ? [")", ")".repeat(open)]
          : type === undefined
            ? [")"]
            : nextIsTyped
              ? ["), (__tsp_rest) => ", effect, ".fail(__tsp_rest).pipe("]
              : ["), "];
      if (next !== undefined && type !== undefined && nextIsTyped) open++;
      edit(marker.close, marker.close, ...suffix);
    });
  };

  const rangeOf = (node: Node): Range => ({ start: startOf(node), end: endOf(node) });

  let usesTry = false;

  /** Names bound by imports from packages whose calls may throw. */
  const collectThrowingImports = () => {
    const names = new Map<string, string>();
    const namespaces = new Map<string, string>();
    for (const statement of sourceFile.statements) {
      if (!isImportDeclaration(statement) || !isStringLiteral(statement.moduleSpecifier)) continue;
      const module = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      const attributes = [...(statement.attributes?.attributes ?? [])];
      const optOut = attributes.find(
        (attribute) =>
          attribute.name.getText(sourceFile) === "throws" &&
          isStringLiteral(attribute.value) &&
          attribute.value.text === "never",
      );
      if (optOut !== undefined && statement.attributes !== undefined) {
        // The attribute is only for the translator; runtimes reject unknown attributes.
        const next = attributes[attributes.indexOf(optOut) + 1];
        if (attributes.length === 1) {
          edit(endOf(statement.moduleSpecifier), endOf(statement.attributes));
        } else {
          edit(startOf(optOut), next === undefined ? endOf(optOut) : startOf(next));
        }
        continue;
      }
      if (!throwsByDefault(module) || clause === undefined || clause.phaseModifier !== undefined) {
        continue;
      }
      if (clause.name !== undefined) names.set(clause.name.text, module);
      const bindings = clause.namedBindings;
      if (bindings !== undefined && isNamespaceImport(bindings)) {
        namespaces.set(bindings.name.text, module);
      }
      if (bindings !== undefined && isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (!element.isTypeOnly) names.set(element.name.text, module);
        }
      }
    }
    return { names, namespaces };
  };
  const throwingImports = collectThrowingImports();

  /** Reports a call in an effect context that may throw and is not wrapped in `try`. */
  const checkThrowingCall = (node: Node & { expression: Node }): void => {
    const callee = node.expression;
    const text = callee.getText(sourceFile);
    let module: string | undefined;
    if (isIdentifier(callee)) module = throwingImports.names.get(callee.text);
    if (isPropertyAccessExpression(callee) && isIdentifier(callee.expression)) {
      module = throwingImports.namespaces.get(callee.expression.text);
    }
    const isBuiltin = isNewExpression(node)
      ? THROWING_CONSTRUCTORS.has(text)
      : THROWING_CALLS.has(text);
    if (module === undefined && !isBuiltin) return;
    const call = isNewExpression(node) ? `new ${text}` : text;
    const optOut =
      module === undefined
        ? ""
        : `, or import "${module}" with { throws: "never" } if its functions never throw`;
    report(
      LanguageError.ThrowingCall,
      rangeOf(callee),
      `\`${call}\` may throw. Wrap the call in \`try\`${optOut}.`,
    );
  };

  /** Line breaks in a replaced source range, kept so that line numbers do not change. */
  const lineBreaksIn = (start: number, end: number): string =>
    "\n".repeat(source.slice(start, end).split("\n").length - 1);

  const isDeferred = (node: Node) => markers.get(node)?.kind === "defer";

  /** Visits the statement after `defer`, which carries the marker itself. */
  const visitDeferred = (statement: Node, context: Context | undefined): void => {
    if (isBlock(statement) && statement.statements.some((child) => isDeferred(child))) {
      visitBlockWithDefers(statement, context);
    } else statement.forEachChild((child) => visit(child, context));
  };
  let deferCount = 0;
  const deferHelpers = new Set<string>();

  /**
   * A block with `defer` statements. Outside effect functions, `defer x`
   * becomes `using __tsp_defer0 = __tsp_defer(() => { x })`, and with `await`
   * in `x`, `await using` of an async function. In an effect function, where
   * `finally` and `using` do not run on failure or interruption, the rest of
   * the block from the first `defer` runs in `Effect.scoped(Effect.gen(...))`,
   * and each `defer x` becomes `yield* Effect.addFinalizer(...)`.
   */
  const visitBlockWithDefers = (
    block: Node & { statements: readonly Node[] },
    context: Context | undefined,
  ): void => {
    if (context?.kind === "module") {
      for (const statement of block.statements) {
        const marker = markers.get(statement);
        if (marker?.kind === "defer") {
          report(LanguageError.DeferInGenBlock, marker);
          edit(marker.start, marker.end);
          visitDeferred(statement, context);
        } else visit(statement, context);
      }
      return;
    }
    if (context?.kind !== "effect") {
      for (const statement of block.statements) {
        const marker = markers.get(statement);
        if (marker?.kind === "defer") emitUsing(statement, marker);
        else visit(statement, context);
      }
      return;
    }

    const effect = effectModule();
    const isBody = block.parent !== undefined && FUNCTION_KINDS.has(block.parent.kind);
    const depth = context.deferDepth ?? 0;
    const inner: Context = { kind: "effect", deferDepth: isBody ? depth : depth + 1 };
    const result = `__tsp_result${deferCount++}`;
    let opened = false;
    for (const statement of block.statements) {
      const marker = markers.get(statement);
      if (marker?.kind !== "defer") {
        visit(statement, opened ? inner : context);
        if (opened && !isBody) checkExits(statement, LanguageError.DeferJump, false);
        continue;
      }
      const open: Piece[] = opened
        ? []
        : [
            isBody ? "return yield* " : `const ${result} = yield* `,
            effect,
            ".scoped(",
            effect,
            ".gen(function* () { ",
          ];
      opened = true;
      edit(
        marker.start,
        marker.end,
        ...open,
        "yield* ",
        effect,
        ".addFinalizer(() => ",
        effect,
        ".gen(function* () {",
      );
      visitDeferred(statement, { kind: "effect" });
      checkExits(statement, LanguageError.DeferExit, true);
      edit(endOf(statement), endOf(statement), " }));");
    }
    const close = endOf(block) - 1;
    const value = depth > 0 ? `{ value: ${result}.value }` : `${result}.value`;
    edit(close, close, isBody ? "})); " : `})); if (${result} !== undefined) return ${value}; `);
  };

  /** `return x` in the nested effect of a block with `defer` becomes `return { value: x }`. */
  const visitDeferredReturn = (node: Node & { expression?: Node }, context: Context): void => {
    const expression = node.expression;
    if (expression === undefined) {
      const keywordEnd = startOf(node) + "return".length;
      edit(keywordEnd, keywordEnd, " { value: undefined }");
      return;
    }
    edit(startOf(expression), startOf(expression), "{ value: ");
    visit(expression, context);
    edit(endOf(expression), endOf(expression), " }");
  };

  /** `defer x` outside effect functions becomes a `using` declaration. */
  const emitUsing = (statement: Node, marker: Marker): void => {
    const isAsync = containsAwait(statement);
    const helper = isAsync ? DEFER_ASYNC : DEFER;
    deferHelpers.add(helper);
    const name = `__tsp_defer${deferCount++}`;
    edit(
      marker.start,
      marker.end,
      isAsync
        ? `await using ${name} = ${helper}(async () => {`
        : `using ${name} = ${helper}(() => {`,
    );
    // Deferred code runs in its own function, outside any generator.
    visitDeferred(statement, undefined);
    checkExits(statement, LanguageError.DeferExit, true);
    edit(endOf(statement), endOf(statement), " });");
  };

  /**
   * Reports `break` and `continue`, and `return` if `includeReturn`, that
   * leave `node`. Nested functions and classes are not searched.
   */
  const checkExits = (node: Node, error: LanguageError, includeReturn: boolean): void => {
    const walk = (
      current: Node,
      loops: number,
      switches: number,
      labels: ReadonlySet<string>,
    ): void => {
      if (FUNCTION_KINDS.has(current.kind) || SCOPE_KINDS.has(current.kind)) return;
      if (isReturnStatement(current) && includeReturn) report(error, rangeOf(current));
      if (isBreakStatement(current) || isContinueStatement(current)) {
        const label = current.label?.text;
        const inside =
          label !== undefined
            ? labels.has(label)
            : isBreakStatement(current)
              ? loops + switches > 0
              : loops > 0;
        if (!inside) report(error, rangeOf(current));
      }
      const isLoop = LOOP_KINDS.has(current.kind);
      const nextLabels = isLabeledStatement(current)
        ? new Set([...labels, current.label.text])
        : labels;
      current.forEachChild((child) =>
        walk(
          child,
          loops + (isLoop ? 1 : 0),
          switches + (isSwitchStatement(current) ? 1 : 0),
          nextLabels,
        ),
      );
    };
    walk(node, 0, 0, new Set());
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
      report(LanguageError.AsyncEffectFunction, marker.keyword);
    }
    if (isGenerator) report(LanguageError.GeneratorEffectFunction, marker.keyword);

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
  if (usesTry) {
    imports.add(`Effect as ${EFFECT}`).add(`Cause as ${CAUSE}`).add(`Predicate as ${PREDICATE}`);
  }
  const helpers = [
    usesTry ? TRY_HELPER : "",
    ...[...deferHelpers].map((name) => DEFER_HELPERS[name]),
  ];
  return generate(source, edits, diagnostics, [...imports], helpers.join(""));
}

const LOOP_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.ForStatement,
  SyntaxKind.ForInStatement,
  SyntaxKind.ForOfStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement,
]);

/** Whether `node` awaits, outside nested functions. */
function containsAwait(node: Node): boolean {
  if (FUNCTION_KINDS.has(node.kind) || SCOPE_KINDS.has(node.kind)) return false;
  if (isAwaitExpression(node)) return true;
  let found = false;
  node.forEachChild((child) => {
    found ||= containsAwait(child);
  });
  return found;
}

const DEFER = "__tsp_defer";
const DEFER_ASYNC = "__tsp_deferAsync";

/** Disposables that run deferred code. */
const DEFER_HELPERS: Record<string, string> = {
  [DEFER]: `
function ${DEFER}(run: () => unknown): Disposable {
  return { [Symbol.dispose]: () => void run() };
}
`,
  [DEFER_ASYNC]: `
function ${DEFER_ASYNC}(run: () => Promise<unknown>): AsyncDisposable {
  return { [Symbol.asyncDispose]: async () => void (await run()) };
}
`,
};

/** Whether calls of functions imported from `module` may throw. */
function throwsByDefault(module: string): boolean {
  const isRelative = module.startsWith(".") || module.startsWith("/");
  const isEffect =
    module === "effect" || module.startsWith("effect/") || module.startsWith("@effect/");
  return !isRelative && !isEffect && !module.endsWith(".tsp");
}

/** Runs a function, turning an exception or a rejected promise into an `UnknownError` failure. */
const TRY_HELPER = `
function ${TRY}<A, E, R>(evaluate: () => ${EFFECT}.Effect<A, E, R>): ${EFFECT}.Effect<A, E | ${CAUSE}.UnknownError, R>;
function ${TRY}<A>(evaluate: () => PromiseLike<A>): ${EFFECT}.Effect<A, ${CAUSE}.UnknownError>;
function ${TRY}<A>(evaluate: () => A): ${EFFECT}.Effect<A, ${CAUSE}.UnknownError>;
function ${TRY}(evaluate: () => unknown): ${EFFECT}.Effect<unknown, unknown, unknown> {
  return ${EFFECT}.suspend(() => {
    let value: unknown;
    try {
      value = evaluate();
    } catch (error) {
      return ${EFFECT}.fail(new ${CAUSE}.UnknownError(error));
    }
    if (${EFFECT}.isEffect(value)) return value;
    if (${PREDICATE}.isPromiseLike(value)) {
      const promise = value;
      return ${EFFECT}.tryPromise(() => promise);
    }
    return ${EFFECT}.succeed(value);
  });
}
`;

function modifiers(node: Node): readonly Node[] {
  return (node as { modifiers?: readonly Node[] }).modifiers ?? [];
}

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
function findMarkerCandidates(source: string, features: Features): Marker[] {
  const tokens = tokenize(source);
  const effect = features.has("effect");
  const candidates: Marker[] = [];
  // Arguments of a marker are ordinary expressions, not markers.
  let argumentsEnd = -1;

  // Indices of closing braces of `catch` clauses, which another clause may follow.
  const catchCloses = new Set<number>();

  for (let index = 0; index < tokens.length; index++) {
    if (features.has("defer")) {
      const deferMarker = deferMarkerAt(tokens, index);
      if (deferMarker !== undefined) {
        candidates.push(deferMarker);
        continue;
      }
    }
    if (!effect) continue;
    const catchMarker = catchMarkerAt(tokens, index, catchCloses);
    if (catchMarker !== undefined) {
      candidates.push(catchMarker);
      continue;
    }
    // `try` followed by anything but `{` is an expression, not a statement.
    const token = tokens[index];
    const afterToken = tokens[index + 1];
    if (
      token?.kind === SyntaxKind.TryKeyword &&
      afterToken !== undefined &&
      afterToken.kind !== SyntaxKind.OpenBraceToken
    ) {
      candidates.push({ kind: "try", start: token.start, end: token.end });
      continue;
    }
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

/** Tokens after which a statement can start. */
const STATEMENT_START_AFTER: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.SemicolonToken,
  SyntaxKind.OpenBraceToken,
  SyntaxKind.CloseBraceToken,
  SyntaxKind.CloseParenToken,
  SyntaxKind.ColonToken,
  SyntaxKind.ElseKeyword,
  SyntaxKind.DoKeyword,
]);

/** Tokens that can start deferred code; `defer (x)` stays a call of `defer`. */
const DEFERRED_START: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.OpenBraceToken,
  SyntaxKind.Identifier,
  SyntaxKind.AwaitKeyword,
  SyntaxKind.NewKeyword,
  SyntaxKind.ThisKeyword,
  SyntaxKind.SuperKeyword,
  SyntaxKind.VoidKeyword,
  SyntaxKind.DeleteKeyword,
  SyntaxKind.TypeOfKeyword,
]);

/** Matches `defer` at the start of a statement, followed by code on the same line. */
function deferMarkerAt(tokens: readonly Token[], index: number): DeferMarker | undefined {
  const keyword = tokens[index];
  const previous = tokens[index - 1];
  const next = tokens[index + 1];
  if (
    // TypeScript 7 scans `defer` as a keyword, for `import defer`.
    (keyword?.kind !== SyntaxKind.Identifier && keyword?.kind !== SyntaxKind.DeferKeyword) ||
    keyword.value !== "defer" ||
    !(
      previous === undefined ||
      keyword.lineBreakBefore ||
      STATEMENT_START_AFTER.has(previous.kind)
    ) ||
    next === undefined ||
    next.lineBreakBefore ||
    !DEFERRED_START.has(next.kind)
  ) {
    return undefined;
  }
  return { kind: "defer", start: keyword.start, end: keyword.end, next: next.start };
}

/** Matches `catch (params) {` or `catch {` after an expression or another clause. */
function catchMarkerAt(
  tokens: readonly Token[],
  index: number,
  catchCloses: Set<number>,
): CatchMarker | undefined {
  const keyword = tokens[index];
  const previous = tokens[index - 1];
  // After `}`, `catch` belongs to a `try` statement unless the `}` ends a clause.
  // Elsewhere it is a clause; clauses that do not follow `!` are reported later.
  if (
    keyword?.kind !== SyntaxKind.CatchKeyword ||
    previous === undefined ||
    (previous.kind === SyntaxKind.CloseBraceToken && !catchCloses.has(index - 1))
  ) {
    return undefined;
  }
  let braceIndex = index + 1;
  const parameters = tokens[braceIndex];
  const hasParameters = parameters?.kind === SyntaxKind.OpenParenToken;
  if (hasParameters) {
    if (parameters.match === undefined) return undefined;
    braceIndex = parameters.match + 1;
  }
  const brace = tokens[braceIndex];
  const close = brace?.match === undefined ? undefined : tokens[brace.match];
  if (brace?.kind !== SyntaxKind.OpenBraceToken || close === undefined) return undefined;
  if (brace.match !== undefined) catchCloses.add(brace.match);
  return {
    kind: "catch",
    start: keyword.start,
    end: keyword.end,
    hasParameters,
    open: brace.start,
    close: close.end,
  };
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
    case "catch":
      return marker.open;
    case "try":
      return marker.start;
    case "defer":
      return marker.next;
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
    if (isBlockShape(node)) return [{ kind: "block", position: startOf(node.body) }];
    const anchors: { kind: Marker["kind"]; position: number }[] = [
      { kind: "function", position: startOf(node) },
    ];
    // A `catch` clause parses as the only argument of a call.
    if (isCallExpression(node.parent) && isBlock(node.body)) {
      anchors.push({ kind: "catch", position: startOf(node.body) });
    }
    return anchors;
  }
  if (isTypeAliasDeclaration(node) && isTypeLiteralNode(node.type)) {
    return [{ kind: "declaration", position: startOf(node.name) }];
  }
  if (isVoidExpression(node)) return [{ kind: "try", position: startOf(node) }];
  if (isExpressionStatement(node) || isBlock(node)) {
    return [{ kind: "defer", position: startOf(node) }];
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
function isBlockShape(node: Node): boolean {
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
  helpers: string,
): TransformResult {
  const sorted = edits.toSorted((a, b) => a.start - b.start || a.seq - b.seq);
  const builder = new MappedCodeBuilder(source);
  let cursor = 0;

  // Source text is not formatted through the generated code: the formatter
  // would indent effect bodies one level deeper, inside `Effect.gen`.
  const copySource = (start: number, end: number) => {
    builder.appendVerbatim(start, end, NOT_FORMATTED);
  };

  for (const { start, end, pieces } of sorted) {
    if (start > cursor) copySource(cursor, start);
    for (const piece of pieces) {
      if (typeof piece === "string") builder.append(piece);
      else if ("copy" in piece) copySource(piece.copy.start, piece.copy.end);
      else builder.appendAtom(piece.atom, piece.to.start, piece.to.end);
    }
    cursor = Math.max(cursor, end);
  }
  if (source.length > cursor) copySource(cursor, source.length);
  if (imports.length > 0) builder.append(`\nimport { ${imports.join(", ")} } from "effect";\n`);
  if (helpers !== "") builder.append(helpers);

  return { ...builder.build(".ts"), diagnostics };
}
