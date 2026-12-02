#!/usr/bin/env node
// `tsplus-fmt`: formats `.tsp` files with oxfmt.
//
//   tsplus-fmt [--check] [paths...]       formats .tsp files in place; `--check` only lists
//                                      unformatted files. Paths default to the current directory.
//   tsplus-fmt --stdin-filepath <path>    formats standard input as the file at `path` and
//                                      prints the result, for editors.
//
// Features come from the nearest tsconfig.json, as for the compiler.
// Options come from the nearest `.oxfmtrc.json`, or from the `fmt` section of the
// nearest Vite+ config, as for `vp fmt`.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { API } from "typescript/async";
import { loadFeatures } from "./features.ts";
import { createFormatter, type FormatConfig } from "./format.ts";

const VITE_CONFIGS = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs"];

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    check: { type: "boolean", default: false },
    "stdin-filepath": { type: "string" },
  },
});

const api = new API();
const format = createFormatter(api);
try {
  process.exitCode = await (values["stdin-filepath"] === undefined
    ? formatFiles(positionals.length > 0 ? positionals : ["."], values.check)
    : formatStdin(values["stdin-filepath"]));
} finally {
  await api.close();
}

async function formatStdin(path: string): Promise<number> {
  const source = await text(process.stdin);
  const file = resolve(path);
  const result = await format(
    source,
    await loadFeatures(api, file),
    await loadOptions(dirname(file)),
  );
  for (const error of result.errors) console.error(`${path}: ${error}`);
  process.stdout.write(result.code);
  return result.errors.length > 0 ? 1 : 0;
}

async function formatFiles(paths: readonly string[], check: boolean): Promise<number> {
  const options = await loadOptions(process.cwd());
  let failed = false;
  for (const file of paths.flatMap((path) => findTsPlusFiles(path))) {
    const source = readFileSync(file, "utf8");
    const result = await format(source, await loadFeatures(api, resolve(file)), options);
    for (const error of result.errors) console.error(`${file}: ${error}`);
    if (result.errors.length > 0) failed = true;
    else if (result.code !== source) {
      if (check) {
        console.error(`${file}: not formatted`);
        failed = true;
      } else writeFileSync(file, result.code);
    }
  }
  return failed ? 1 : 0;
}

/**
 * `.tsp` files at `path`. In a Git repository, directories are searched
 * without ignored files; elsewhere, without `node_modules` and dot directories.
 */
function findTsPlusFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  const git = spawnSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", "*.tsp"],
    { cwd: path, encoding: "utf8" },
  );
  if (git.status === 0) {
    return git.stdout
      .split("\n")
      .filter((file) => file !== "" && existsSync(join(path, file)))
      .map((file) => relative(".", join(path, file)));
  }
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name.startsWith(".")
        ? []
        : findTsPlusFiles(child);
    }
    return entry.name.endsWith(".tsp") ? [relative(".", child)] : [];
  });
}

/** Options from the nearest `.oxfmtrc.json` or Vite+ config at or above `directory`. */
async function loadOptions(directory: string): Promise<FormatConfig> {
  for (let current = directory; ; current = dirname(current)) {
    const oxfmtrc = join(current, ".oxfmtrc.json");
    if (existsSync(oxfmtrc)) return formatOptions(JSON.parse(readFileSync(oxfmtrc, "utf8")));
    const vite = VITE_CONFIGS.map((name) => join(current, name)).find((path) => existsSync(path));
    if (vite !== undefined) {
      const module = (await import(pathToFileURL(vite).href)) as { default?: unknown };
      const config =
        typeof module.default === "function"
          ? await module.default({ command: "build", mode: "production" })
          : module.default;
      return formatOptions((config as { fmt?: unknown } | undefined)?.fmt ?? {});
    }
    if (dirname(current) === current) return {};
  }
}

/** Formatting options without the ones that select files. */
function formatOptions(config: unknown): FormatConfig {
  const {
    ignorePatterns: _ignore,
    overrides: _overrides,
    ...options
  } = config as FormatConfig & {
    ignorePatterns?: unknown;
    overrides?: unknown;
  };
  return options;
}
