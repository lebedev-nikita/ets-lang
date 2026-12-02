import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { TodoStore, TodoStoreFile } from "./store.ets";

const withStore = (path: string) =>
  Effect.provide(TodoStoreFile(path).pipe(Layer.provide(NodeServices.layer)));

const tempFile = () => join(mkdtempSync(join(tmpdir(), "todo-")), "todos.json");

test("adds, completes and lists todos across loads", async () => {
  const path = tempFile();
  const todos = await Effect.runPromise(
    effect {
      const store = TodoStore!;
      store.add("first")!;
      store.add("second")!;
      store.complete(1)!;
      return store.list()!;
    }.pipe(withStore(path)),
  );
  expect(todos.map(({ id, done }) => ({ id, done }))).toEqual([
    { id: 1, done: true },
    { id: 2, done: false },
  ]);
});

test("fails with TodoNotFound for an unknown id", async () => {
  const error = await Effect.runPromise(
    effect {
      return TodoStore!.complete(42)! catch (e) {
        return e;
      };
    }.pipe(withStore(tempFile())),
  );
  expect(error).toMatchObject({ _tag: "TodoNotFound", id: 42 });
});

test("fails with CorruptStore for invalid JSON", async () => {
  const path = tempFile();
  writeFileSync(path, "{ broken");
  const error = await Effect.runPromise(
    effect {
      return TodoStore!.list()! catch (e) {
        return e;
      };
    }.pipe(withStore(path)),
  );
  expect(error).toMatchObject({ _tag: "CorruptStore", path });
});
