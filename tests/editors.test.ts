import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";

const grammar = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      "..",
      "editors",
      "vscode",
      "syntaxes",
      "ets.injection.tmLanguage.json",
    ),
    "utf8",
  ),
) as { repository: Record<string, { match: string }> };

/** Words that a pattern of the VS Code injection grammar highlights in a line. */
const highlighted = (rule: string, line: string) =>
  [...line.matchAll(new RegExp(grammar.repository[rule]?.match ?? "", "g"))].map(
    (match) => match[0],
  );

describe("VS Code injection grammar", () => {
  test("highlights effect and gen markers", () => {
    expect(highlighted("marker", "export effect function f() {")).toEqual(["effect"]);
    expect(highlighted("marker", 'effect("span") function f() {')).toEqual(["effect"]);
    expect(highlighted("marker", "const g = effect (x) => x!")).toEqual(["effect"]);
    expect(highlighted("marker", "const p = effect {")).toEqual(["effect"]);
    expect(highlighted("marker", "{ effect add(title) {")).toEqual(["effect"]);
    expect(highlighted("marker", "const o = gen(Option) {")).toEqual(["gen"]);
  });

  test("highlights declarations", () => {
    expect(highlighted("declaration", "export error NotFound { id: number }")).toEqual(["error"]);
    expect(highlighted("declaration", 'service("my/Users") Users {')).toEqual(["service"]);
    expect(highlighted("layer", "export layer(Users) UsersLive {")).toEqual(["layer"]);
  });

  test("leaves identifiers with the same names alone", () => {
    expect(highlighted("marker", "const effect = 1; effect(2); effect.run();")).toEqual([]);
    expect(highlighted("declaration", "console.error(error.message); throw error;")).toEqual([]);
    expect(highlighted("layer", "const layer = Layer.merge(a, b);")).toEqual([]);
  });

  test("highlights postfix ! but not !=", () => {
    expect(highlighted("unwrap", "const x = a()!.b! + c[0]!;")).toEqual(["!", "!", "!"]);
    expect(highlighted("unwrap", "if (a != b && !c) {}")).toEqual([]);
  });
});
