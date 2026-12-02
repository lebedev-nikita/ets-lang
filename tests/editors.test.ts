import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { type Token, tokenize } from "./textmate.ts";

const root = join(import.meta.dirname, "..");
const etsFiles = [
  "examples/hello/main.ets",
  "examples/hello/users.ets",
  "examples/hello/users.test.ets",
  "examples/todo/import.ets",
  "examples/todo/import.test.ets",
  "examples/todo/main.ets",
  "examples/todo/store.ets",
  "examples/todo/store.test.ets",
  "examples/todo/todo.ets",
];

/** The innermost scope of each token with the given text, in order. */
const scopesOf = (tokens: readonly Token[], text: string) =>
  tokens.filter((token) => token.text.trim() === text).map((token) => token.scopes.at(-1));

const isKeyword = (scope: string | undefined) =>
  scope !== undefined && /^(keyword|storage)\./.test(scope);

describe("VS Code grammar", () => {
  test("highlights TypeScript keywords inside ETS-Lang constructs", async () => {
    const statementKeywords = new Set(["const", "let", "return", "if", "throw", "new", "function"]);
    for (const file of etsFiles) {
      const tokens = await tokenize(readFileSync(join(root, file), "utf8"));
      const misplaced = tokens
        .filter((token) => statementKeywords.has(token.text.trim()))
        .filter((token) => !isKeyword(token.scopes.at(-1)))
        .map((token) => `${file}:${token.line + 1} ${token.text.trim()}`);
      expect(misplaced).toEqual([]);
    }
  });

  test("highlights ETS-Lang keywords", async () => {
    const tokens = await tokenize(
      [
        "export effect function f() {}",
        'effect("span") function g() {}',
        "const h = effect (x: number) => x!;",
        "const o = { effect add(title) { return title; } };",
        "const b = effect { return 1; };",
        "const p = gen(Option) { return 1; };",
        "export error NotFound { id: number }",
        'export service("my/Users") Users { find(id: number): Effect.Effect<User> }',
        "export layer(Users) UsersLive(path: string) { return {}; }",
        "const t = try parse(text)! catch (e: SyntaxError) { throw new Invalid({}); };",
      ].join("\n"),
    );
    expect(scopesOf(tokens, "effect")).toEqual(Array(5).fill("storage.modifier.ets"));
    expect(scopesOf(tokens, "gen")).toEqual(["storage.modifier.ets"]);
    expect(scopesOf(tokens, "error")).toEqual(["storage.type.ets"]);
    expect(scopesOf(tokens, "service")).toEqual(["storage.type.ets"]);
    expect(scopesOf(tokens, "layer")).toEqual(["storage.type.ets"]);
    expect(scopesOf(tokens, "try")).toEqual(["keyword.control.trycatch.ts"]);
    expect(scopesOf(tokens, "catch")).toEqual(["keyword.control.trycatch.ts"]);
    expect(scopesOf(tokens, "export")).toEqual(Array(4).fill("keyword.control.export.ts"));
    expect(scopesOf(tokens, "NotFound")).toEqual(["entity.name.type.class.ts"]);
    expect(scopesOf(tokens, "string")).toEqual(["support.type.primitive.ts"]);
    expect(scopesOf(tokens, "SyntaxError")).toEqual(["entity.name.type.ts"]);
  });

  test("leaves identifiers with the same names alone", async () => {
    const tokens = await tokenize(
      [
        "const effect = 1; effect(2); effect.run();",
        "console.error(error.message); throw error;",
        "const layer = Layer.merge(a, b); promise.catch(f); const tryAgain = 1;",
      ].join("\n"),
    );
    for (const word of ["effect", "error", "layer", "catch"]) {
      expect(scopesOf(tokens, word).filter(isKeyword)).toEqual([]);
    }
  });
});
