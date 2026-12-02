// Tokenizes `.tsp` source the way VS Code does: with the TypeScript TextMate
// grammar of VS Code and the grammars of the TS Plus extension.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import oniguruma from "vscode-oniguruma";
import textmate, { type StateStack } from "vscode-textmate";

// vscode-textmate and vscode-oniguruma are CommonJS modules.
const { INITIAL, parseRawGrammar, Registry } = textmate;

const require = createRequire(import.meta.url);
const syntaxes = join(import.meta.dirname, "..", "editors", "vscode", "syntaxes");

const grammarPaths: Record<string, string> = {
  "source.tsplus": join(syntaxes, "tsplus.tmLanguage.json"),
  "tsplus.injection": join(syntaxes, "tsplus.injection.tmLanguage.json"),
  "source.ts": require.resolve("tm-grammars/grammars/typescript.json"),
};

const onigLib = (async () => {
  await oniguruma.loadWASM(readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm")));
  return {
    createOnigScanner: (patterns: string[]) => new oniguruma.OnigScanner(patterns),
    createOnigString: (text: string) => new oniguruma.OnigString(text),
  };
})();

const registry = new Registry({
  onigLib,
  loadGrammar: async (scopeName) => {
    const path = grammarPaths[scopeName];
    return path === undefined ? null : parseRawGrammar(readFileSync(path, "utf8"), path);
  },
  getInjections: (scopeName) => (scopeName === "source.tsplus" ? ["tsplus.injection"] : undefined),
});

export interface Token {
  readonly line: number;
  readonly text: string;
  readonly scopes: readonly string[];
}

/** Tokens of the source, as VS Code highlights them. */
export async function tokenize(source: string): Promise<Token[]> {
  const grammar = await registry.loadGrammar("source.tsplus");
  if (grammar === null) throw new Error("The TS Plus grammar did not load");
  const tokens: Token[] = [];
  let state: StateStack = INITIAL;
  source.split("\n").forEach((text, line) => {
    const result = grammar.tokenizeLine(text, state);
    for (const token of result.tokens) {
      tokens.push({
        line,
        text: text.slice(token.startIndex, token.endIndex),
        scopes: token.scopes,
      });
    }
    state = result.ruleStack;
  });
  return tokens;
}
