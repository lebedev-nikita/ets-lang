import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { build } from "vite";
import { tsplus } from "../src/vite.ts";

const root = join(import.meta.dirname, "..");
const example = join(root, "examples", "hello");
const expectedOutput = "Hello, Ada!\nFailed with UserNotFound\n";

const run = (command: string, args: readonly string[]) =>
  spawnSync(command, args, { cwd: root, encoding: "utf8", timeout: 60_000 });

describe("running .tsp", () => {
  test("with the Bun preload plugin", () => {
    const result = run("bun", ["--preload", "./src/+bunPreload.ts", join(example, "main.tsp")]);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(expectedOutput);
  });

  test("reports language errors under Bun", () => {
    const dir = mkdtempSync(join(tmpdir(), "tsplus-"));
    try {
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify({
          contentMappers: [
            { package: "tsplus", extensions: [".tsp"], options: { features: ["effect"] } },
          ],
        }),
      );
      writeFileSync(join(dir, "bad.tsp"), "function f() {\n  return g()!;\n}\n");
      const result = run("bun", ["--preload", "./src/+bunPreload.ts", join(dir, "bad.tsp")]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("bad.tsp:2:13 - tsplus1001:");
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  test("after a Vite build", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "tsplus-build-"));
    try {
      await build({
        root: example,
        configFile: false,
        logLevel: "silent",
        plugins: [tsplus()],
        build: { ssr: "main.tsp", outDir, emptyOutDir: true },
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
          join(root, "examples", "todo", "main.tsp"),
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

test("runs .tsp without enabled features as TypeScript under Bun", () => {
  const dir = mkdtempSync(join(tmpdir(), "tsplus-"));
  try {
    writeFileSync(join(dir, "plain.tsp"), "const name: string = 'Ada';\nconsole.log(name);\n");
    const result = run("bun", ["--preload", "./src/+bunPreload.ts", join(dir, "plain.tsp")]);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe("Ada\n");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("runs deferred code on exit from blocks, failures and interruptions under Bun", () => {
  const result = run("bun", [
    "--preload",
    "./src/+bunPreload.ts",
    join(root, "tests", "fixtures", "defer", "main.tsp"),
  ]);
  expect(result.stderr).toBe("");
  expect(result.stdout.replace(/^\[.*\] INFO \(#\d+\): /m, "")).toBe(
    [
      "body",
      "hello",
      "world",
      "open a",
      "close a",
      "open b",
      "close b",
      "load",
      "async cleanup",
      "cleanup after failure",
      'Failure(Cause([Fail("boom")]))',
      "inner cleanup",
      "inner cleanup",
      "early late",
      "cleanup after interruption",
      "",
    ].join("\n"),
  );
});
