// Formats `.tsp` source with oxfmt.
//
// oxfmt formats only the languages it knows, so TS Plus constructs are first
// encoded as TypeScript that oxfmt lays out the same way, and decoded after
// formatting. Each encoded construct carries an identifier made of a prefix
// character that does not occur in the source and the index of the construct,
// padded to the width of the original syntax so that lines wrap as they would
// with it:
//
// - `effect function f()` becomes `function ɵ0ɵɵɵɵf()`, and `effect m()` in a
//   class or an object becomes `ɵ0ɵɵɵɵm()`;
// - `effect (x) => {` becomes `(ɵ0ɵɵ, x) => {`, and `effect {` becomes
//   `((ɵ0) => {`, so they format like any arrow function;
// - `x! catch (e: T) { ... }` becomes `x!((ɵ0, e: T) => { ... })`;
// - `error Name { ... }` becomes `type ɵ0Name = { ... }`;
// - `layer(S) Name(params) { ... }` becomes `function ɵ0ɵɵName(params) { ... }`;
// - `try x` becomes `void x`; `void` expressions are told apart by their order;
// - `defer x` becomes `ɵ0ɵɵ: x`, a labeled statement.
//
// Marker arguments, such as `"span"` in `effect("span")`, are kept as written.
import { type FormatConfig, format as oxfmt } from "oxfmt";
import { type Node, type SourceFile, SyntaxKind } from "typescript/ast";
import {
  isArrowFunction,
  isCallExpression,
  isIdentifier,
  isLabeledStatement,
  isParameterDeclaration,
  isParenthesizedExpression,
  isTypeAliasDeclaration,
  isVoidExpression,
} from "typescript/ast/is";
import type { API } from "typescript/async";
import { type Constructs, findConstructs, type Range } from "./translate.ts";
import type { Features } from "./features.ts";

export type { FormatConfig };

export interface FormatResult {
  /** The formatted source, or the source unchanged if it could not be formatted. */
  readonly code: string;
  /** Why the source could not be formatted. */
  readonly errors: readonly string[];
}

/** Formats `.tsp` source with the enabled features; see {@link createFormatter}. */
export type Formatter = (
  source: string,
  features: Features,
  options?: FormatConfig,
) => Promise<FormatResult>;

/** How an encoded construct is restored. */
type Entry =
  | { readonly kind: "function"; readonly marker: string; readonly anonymous: boolean }
  | { readonly kind: "method" | "arrow" | "block"; readonly marker: string }
  | { readonly kind: "catch" | "defer" }
  | { readonly kind: "declaration"; readonly marker: string }
  | { readonly kind: "layer"; readonly marker: string; readonly hasParameters: boolean };

interface Replacement extends Range {
  readonly text: string;
}

/** Characters for encoded identifiers; the first one that the source does not contain is used. */
const PREFIXES = ["ɵ", "ʘ", "ǂ"];

/**
 * Creates a formatter for `.tsp` source that formats with oxfmt, so `.tsp`
 * files get the same style as TypeScript files. Source without enabled
 * features is formatted as TypeScript. `api` parses source text.
 */
export function createFormatter(api: API): Formatter {
  return async (source, features, options = {}) => {
    if (features.size === 0) {
      const formatted = await oxfmt("source.ts", source, options);
      return formatted.errors.length > 0
        ? { code: source, errors: formatted.errors.map((error) => error.message) }
        : { code: formatted.code, errors: [] };
    }
    const prefix = PREFIXES.find((candidate) => !source.includes(candidate));
    if (prefix === undefined) {
      return { code: source, errors: [`The source contains all of ${PREFIXES.join(" ")}`] };
    }
    const encoded = encode(source, await findConstructs(api, source, features), prefix);
    const formatted = await oxfmt("source.ts", encoded.text, options);
    if (formatted.errors.length > 0) {
      return { code: source, errors: formatted.errors.map((error) => error.message) };
    }
    const code = await decode(api, formatted.code, encoded.entries, encoded.tries, prefix);
    if (code.includes(prefix)) {
      return { code: source, errors: ["A TS Plus construct could not be restored"] };
    }
    return { code, errors: [] };
  };
}

function encode(source: string, { markers, voids }: Constructs, prefix: string) {
  const replacements: Replacement[] = [];
  const entries: Entry[] = [];
  const tries = new Set<number>();
  const replace = (start: number, end: number, text: string) => {
    replacements.push({ start, end, text });
  };
  /** The identifier of the next entry, padded to `width` characters. */
  const nextId = (width: number) => {
    const id = `${prefix}${entries.length}`;
    return id + prefix.repeat(Math.max(0, width - id.length));
  };
  const skipSpaces = (position: number) => {
    let result = position;
    while (/\s/.test(source[result] ?? "")) result++;
    return result;
  };

  for (const { marker, node, name, parametersOpen, parameters } of markers) {
    switch (marker.kind) {
      case "function": {
        const text = source.slice(marker.start, marker.end);
        const width = marker.next - marker.start;
        replace(marker.start, marker.next, "");
        if (node === SyntaxKind.MethodDeclaration && name !== undefined) {
          replace(name, name, nextId(width));
          entries.push({ kind: "method", marker: text });
        } else if (node === SyntaxKind.ArrowFunction) {
          const [first] = parameters;
          if (parametersOpen !== undefined) {
            const separator = parameters.length > 0 ? ", " : "";
            replace(parametersOpen, parametersOpen, nextId(width - separator.length) + separator);
          } else if (first !== undefined) {
            replace(first.start, first.start, `(${nextId(width - 4)}, `);
            replace(first.end, first.end, ")");
          }
          entries.push({ kind: "arrow", marker: text });
        } else if (name !== undefined) {
          replace(name, name, nextId(width));
          entries.push({ kind: "function", marker: text, anonymous: false });
        } else {
          // `function` and `*`, after which the name would be.
          let position = skipSpaces(marker.next + "function".length);
          if (source[position] === "*") position++;
          replace(position, position, ` ${nextId(width)} `);
          entries.push({ kind: "function", marker: text, anonymous: true });
        }
        break;
      }
      case "block":
        // Parenthesized, so that member access after the block applies to it;
        // the formatter drops parentheses that are not needed.
        replace(marker.start, marker.open, `((${nextId(marker.open - marker.start - 7)}) => `);
        replace(marker.close, marker.close, ")");
        entries.push({ kind: "block", marker: source.slice(marker.start, marker.end) });
        break;
      case "catch":
        if (marker.hasParameters) {
          const open = skipSpaces(marker.end);
          replace(marker.start, open + 1, `((${nextId(3)}, `);
          replace(marker.open, marker.open, "=> ");
        } else {
          replace(marker.start, marker.open, `((${nextId(3)}) => `);
        }
        replace(marker.close, marker.close, ")");
        entries.push({ kind: "catch" });
        break;
      case "declaration":
        replace(
          marker.start,
          marker.name.start,
          `type ${nextId(marker.name.start - marker.start - 7)}`,
        );
        replace(marker.name.end, marker.name.end, " =");
        entries.push({ kind: "declaration", marker: source.slice(marker.start, marker.end) });
        break;
      case "layer": {
        const width = marker.name.start - marker.start - 9 - (marker.hasParameters ? 0 : 2);
        replace(marker.start, marker.name.start, `function ${nextId(width)}`);
        if (!marker.hasParameters) replace(marker.name.end, marker.name.end, "()");
        entries.push({
          kind: "layer",
          marker: source.slice(marker.start, marker.end),
          hasParameters: marker.hasParameters,
        });
        break;
      }
      case "try":
        replace(marker.start, marker.end, "void");
        tries.add(marker.start);
        break;
      case "defer":
        // A label of the deferred statement, as wide as `defer`.
        replace(marker.start, marker.end, `${nextId(marker.end - marker.start - 1)}:`);
        entries.push({ kind: "defer" });
        break;
    }
  }
  return {
    text: apply(source, replacements),
    entries,
    tries: voids.map((position) => tries.has(position)),
  };
}

async function decode(
  api: API,
  text: string,
  entries: readonly Entry[],
  tries: readonly boolean[],
  prefix: string,
): Promise<string> {
  await using retained = await api.createSourceFile("/tsplus/formatted.ts", text);
  const sourceFile = retained.sourceFile;
  const replacements: Replacement[] = [];
  const replace = (start: number, end: number, replacement: string) => {
    replacements.push({ start, end, text: replacement });
  };
  const startOf = (node: Node) => node.getStart(sourceFile);
  const pattern = new RegExp(`^${prefix}(\\d+)${prefix}*`);

  let voidIndex = 0;
  const visit = (node: Node): void => {
    if (isVoidExpression(node) && tries[voidIndex++] === true) {
      replace(startOf(node), startOf(node) + "void".length, "try");
    }
    if (isIdentifier(node)) {
      const match = pattern.exec(node.text);
      const entry = match === null ? undefined : entries[Number(match[1])];
      if (match !== null && entry !== undefined) {
        restore(sourceFile, node, entry, node.text.slice(match[0].length), replace);
      }
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return apply(text, replacements);
}

/** Restores the construct that the identifier `id` encodes; `name` is the rest of the identifier. */
function restore(
  sourceFile: SourceFile,
  id: Node,
  entry: Entry,
  name: string,
  replace: (start: number, end: number, text: string) => void,
) {
  const text = sourceFile.text;
  const startOf = (node: Node) => node.getStart(sourceFile);
  const child = (node: Node, kind: SyntaxKind) =>
    node.getChildren(sourceFile).find((candidate) => candidate.kind === kind);
  const parent = id.parent;

  switch (entry.kind) {
    case "function": {
      // The marker goes before `async`, as written.
      const first =
        modifiersOf(parent).find((modifier) => modifier.kind === SyntaxKind.AsyncKeyword) ??
        child(parent, SyntaxKind.FunctionKeyword);
      if (first !== undefined) replace(startOf(first), startOf(first), `${entry.marker} `);
      replace(startOf(id), id.end, entry.anonymous ? "" : name);
      return;
    }
    case "method":
      replace(startOf(id), id.end, `${entry.marker} ${name}`);
      return;
    case "layer": {
      const keyword = child(parent, SyntaxKind.FunctionKeyword);
      const body = child(parent, SyntaxKind.Block);
      if (keyword === undefined || body === undefined) return;
      replace(startOf(keyword), id.end, `${entry.marker} ${name}`);
      if (!entry.hasParameters) replace(id.end, startOf(body), " ");
      return;
    }
    case "defer":
      if (isLabeledStatement(parent)) replace(startOf(id), startOf(parent.statement), "defer ");
      return;
    case "declaration": {
      const keyword = child(parent, SyntaxKind.TypeKeyword);
      if (!isTypeAliasDeclaration(parent) || keyword === undefined) return;
      replace(startOf(keyword), startOf(parent.type), `${entry.marker} ${name} `);
      // The semicolon after the type.
      replace(parent.type.end, parent.end, "");
      return;
    }
  }

  // The other constructs are encoded as the first parameter of an arrow function.
  const arrow = parent.parent;
  if (!isParameterDeclaration(parent) || arrow === undefined || !isArrowFunction(arrow)) return;
  const [, second] = arrow.parameters;
  const rest = arrow.parameters.slice(1);
  switch (entry.kind) {
    case "arrow":
      replace(startOf(arrow), startOf(arrow), `${entry.marker} `);
      if (second !== undefined) replace(startOf(parent), startOf(second), "");
      else if (child(arrow, SyntaxKind.OpenParenToken) !== undefined) {
        replace(startOf(parent), parent.end, "");
      } else replace(startOf(parent), parent.end, "()");
      return;
    case "block": {
      // Parentheses that the formatter kept around the block.
      const outer = isParenthesizedExpression(arrow.parent) ? arrow.parent : arrow;
      replace(startOf(outer), startOf(arrow.body), `${entry.marker} `);
      replace(arrow.end, outer.end, "");
      return;
    }
    case "catch": {
      const call = arrow.parent;
      if (call === undefined || !isCallExpression(call)) return;
      const last = rest.at(-1);
      const parameters =
        second === undefined || last === undefined
          ? ""
          : `(${text.slice(startOf(second), last.end)}) `;
      replace(call.expression.end, startOf(arrow.body), ` catch ${parameters}`);
      replace(arrow.end, call.end, "");
      return;
    }
  }
}

function modifiersOf(node: Node): readonly Node[] {
  return (node as { modifiers?: readonly Node[] }).modifiers ?? [];
}

/** Applies non-overlapping replacements; insertions come before replacements at the same position. */
function apply(text: string, replacements: readonly Replacement[]): string {
  const sorted = replacements.toSorted((a, b) => a.start - b.start || a.end - b.end);
  let result = "";
  let cursor = 0;
  for (const { start, end, text: replacement } of sorted) {
    result += text.slice(cursor, start) + replacement;
    cursor = Math.max(cursor, end);
  }
  return result + text.slice(cursor);
}
