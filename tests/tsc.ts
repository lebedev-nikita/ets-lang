import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const fixtures = join(import.meta.dirname, "fixtures");

export interface Diagnostic {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly code: string;
}

/**
 * Type-checks a fixture project with `tsc --runExternalCode`, which runs this
 * package as the content mapper for `.ets` files.
 */
export function checkFixture(name: string): Diagnostic[] {
  // Fixture projects resolve the `ets-lang` content mapper package from here.
  const link = join(fixtures, "node_modules", "ets-lang");
  if (!existsSync(link)) {
    mkdirSync(join(fixtures, "node_modules"), { recursive: true });
    symlinkSync(root, link, "dir");
  }

  const result = spawnSync(
    join(root, "node_modules", ".bin", "tsc"),
    ["--runExternalCode", "--pretty", "false", "-p", join(fixtures, name, "tsconfig.json")],
    { cwd: root, encoding: "utf8", timeout: 60_000 },
  );
  if (result.error !== undefined) throw result.error;

  return result.stdout.split("\n").flatMap((line) => {
    const match = /^(?<file>.+)\((?<line>\d+),(?<column>\d+)\): error (?<code>\w+):/.exec(line);
    if (match?.groups === undefined) return [];
    const { file = "", line: row = "", column = "", code = "" } = match.groups;
    return [
      {
        file: file.slice(file.lastIndexOf("/") + 1),
        line: Number(row),
        column: Number(column),
        code,
      },
    ];
  });
}
