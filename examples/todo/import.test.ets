import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { readTitles } from "./import.ets";

const run = <A, E>(effect: Effect.Effect<A, E, NodeServices.NodeServices>) =>
  Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)));

const yamlFile = (text: string) => {
  const path = join(mkdtempSync(join(tmpdir(), "import-")), "todos.yaml");
  writeFileSync(path, text);
  return path;
};

test("reads titles from a YAML list", async () => {
  expect(await run(readTitles(yamlFile("- Buy milk\n- Write docs\n")))).toEqual([
    "Buy milk",
    "Write docs",
  ]);
});

test("turns an exception from the YAML parser into InvalidImport", async () => {
  const path = yamlFile("- [unclosed\n");
  const error = await run(effect {
    return readTitles(path)! catch (e) {
      return e;
    };
  });
  expect(error).toMatchObject({ _tag: "InvalidImport", path });
});

test("try turns a rejected promise into a typed failure", async () => {
  const reason = await run(effect {
    return try Promise.reject(new Error("offline"))! catch (e) {
      return String(e.cause);
    };
  });
  expect(reason).toBe("Error: offline");
});

test("try is lazy until unwrapped", async () => {
  let calls = 0;
  const counted = try (() => ++calls)();
  expect(calls).toBe(0);
  expect(
    await run(effect {
      return [counted!, counted!];
    }),
  ).toEqual([1, 2]);
});
