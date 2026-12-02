// Tokens of `.tsp` source, for finding TS Plus syntax before parsing.
import { SyntaxKind } from "typescript/ast";
import { createScanner } from "typescript/ast/scanner";

export interface Range {
  readonly start: number;
  readonly end: number;
}

export interface Token extends Range {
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
export function tokenize(source: string): Token[] {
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
