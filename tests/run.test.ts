import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { build } from "vite";
import { ets } from "../src/vite.ts";

const root = join(import.meta.dirname, "..");
const example = join(root, "examples", "hello");
const expectedOutput = "Hello, Ada!\nFailed with UserNotFound\n";

const run = (command: string, args: readonly string[]) =>
  spawnSync(command, args, { cwd: root, encoding: "utf8", timeout: 60_000 });

describe("running .ets", () => {
  test("with the Bun preload plugin", () => {
    const result = run("bun", ["--preload", "./src/+bunPreload.ts", join(example, "main.ets")]);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(expectedOutput);
  });

  test("reports language errors under Bun", () => {
    const dir = mkdtempSync(join(tmpdir(), "ets-"));
    try {
      writeFileSync(join(dir, "bad.ets"), "function f() {\n  return g()!;\n}\n");
      const result = run("bun", ["--preload", "./src/+bunPreload.ts", join(dir, "bad.ets")]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("bad.ets:2:13 - ets1001:");
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  test("after a Vite build", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "ets-build-"));
    try {
      await build({
        root: example,
        configFile: false,
        logLevel: "silent",
        plugins: [ets()],
        build: { ssr: "main.ets", outDir, emptyOutDir: true },
      });
      // Run from the example so that `effect` resolves from this repository.
      const bundle = join(example, ".bundle.mjs");
      writeFileSync(bundle, readFileSync(join(outDir, "main.js")));
      try {
        const result = run("node", [bundle]);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(expectedOutput);
      } finally {
        rmSync(bundle);
      }
    } finally {
      rmSync(outDir, { recursive: true });
    }
  });

  test("the todo CLI with Bun", () => {
    const dir = mkdtempSync(join(tmpdir(), "todo-"));
    const todo = (...args: string[]) =>
      spawnSync(
        "bun",
        [
          "--preload",
          join(root, "src", "+bunPreload.ts"),
          join(root, "examples", "todo", "main.ets"),
          ...args,
        ],
        { cwd: dir, encoding: "utf8", timeout: 60_000 },
      );
    try {
      expect(todo("add", "Write a program").stdout).toBe("Added #1: Write a program\n");
      expect(todo("done", "1").stdout).toBe("Done #1: Write a program\n");
      expect(todo("list").stdout).toBe("[x] #1 Write a program\n");
      writeFileSync(join(dir, "more.yaml"), "- Read the docs\n");
      expect(todo("import", "more.yaml").stdout).toBe("Added #2: Read the docs\n");
      writeFileSync(join(dir, "bad.yaml"), "- [unclosed\n");
      expect(todo("import", "bad.yaml").stderr).toMatch(/^Cannot import bad.yaml: YAMLParseError/);
      const missing = todo("done", "42");
      expect(missing.stderr).toBe("No todo with id 42\n");
      expect(missing.status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
