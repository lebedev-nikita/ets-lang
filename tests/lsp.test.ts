import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createMessageConnection,
  type MessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-jsonrpc/node";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";

const root = join(import.meta.dirname, "..");
const todo = join(root, "examples", "todo");
const invalid = join(root, "tests", "fixtures", "invalid");

/**
 * A TypeScript 7.1 language server session, as editors start it: `tsc`
 * directly, or through `tsplus-lsp`.
 */
async function startServer(folder: string, command = "tsc"): Promise<MessageConnection> {
  const args =
    command === "tsc"
      ? [join(root, "node_modules", "typescript", "bin", "tsc"), "--lsp", "--stdio"]
      : [join(root, "src", "+lsp.ts")];
  const server = spawn(process.execPath, args, { cwd: root, stdio: ["pipe", "pipe", "inherit"] });
  const connection = createMessageConnection(
    new StreamMessageReader(server.stdout),
    new StreamMessageWriter(server.stdin),
  );
  connection.onRequest("workspace/configuration", (params: { items: unknown[] }) =>
    params.items.map(() => ({})),
  );
  connection.onRequest(() => null);
  connection.onClose(() => server.kill());
  connection.listen();
  await connection.sendRequest("initialize", {
    processId: process.pid,
    rootUri: `file://${folder}`,
    workspaceFolders: [{ uri: `file://${folder}`, name: "folder" }],
    capabilities: { textDocument: { diagnostic: {} }, workspace: { configuration: true } },
    initializationOptions: { runExternalCode: true },
  });
  await connection.sendNotification("initialized", {});
  return connection;
}

/** Opens a file and returns helpers that locate text in it. */
async function open(connection: MessageConnection, path: string) {
  const text = readFileSync(path, "utf8");
  const uri = `file://${path}`;
  await connection.sendNotification("textDocument/didOpen", {
    textDocument: { uri, languageId: "tsplus", version: 1, text },
  });
  const at = (needle: string, offset = 0) => {
    const lines = text.slice(0, text.indexOf(needle) + offset).split("\n");
    return {
      textDocument: { uri },
      position: { line: lines.length - 1, character: lines.at(-1)?.length ?? 0 },
    };
  };
  return { uri, at };
}

describe("TypeScript language server with the content mapper", () => {
  let connection: MessageConnection;
  beforeAll(async () => {
    connection = await startServer(todo);
  });
  afterAll(async () => {
    await connection.sendRequest("shutdown");
    await connection.sendNotification("exit");
    connection.dispose();
  });

  test("shows types inferred through TS Plus syntax", async () => {
    const { at } = await open(connection, join(todo, "store.tsp"));
    const hover = await connection.sendRequest<{ contents: { value: string } }>(
      "textDocument/hover",
      at("effect add(title)", "effect add(".length),
    );
    expect(hover.contents.value).toContain("title: string");
  });

  test("goes to declarations in other .tsp files", async () => {
    const { at } = await open(connection, join(todo, "store.tsp"));
    const [definition] = await connection.sendRequest<
      { uri: string; range: { start: { line: number } } }[]
    >("textDocument/definition", at("new TodoNotFound", "new ".length));
    expect(definition?.uri).toBe(`file://${join(todo, "todo.tsp")}`);
    expect(
      readFileSync(join(todo, "todo.tsp"), "utf8").split("\n")[definition?.range.start.line ?? 0],
    ).toContain("error TodoNotFound");
  });

  test("does not format .tsp through the generated code", async () => {
    const { uri } = await open(connection, join(todo, "main.tsp"));
    const edits = await connection.sendRequest<unknown[] | null>("textDocument/formatting", {
      textDocument: { uri },
      options: { tabSize: 2, insertSpaces: true },
    });
    expect(edits ?? []).toEqual([]);
  });
});

test("reports language errors as diagnostics", async () => {
  const connection = await startServer(invalid);
  try {
    const { uri } = await open(connection, join(invalid, "errors.tsp"));
    const report = await connection.sendRequest<{ items: { code: number }[] }>(
      "textDocument/diagnostic",
      {
        textDocument: { uri },
      },
    );
    expect(report.items.map((item) => item.code)).toEqual(
      expect.arrayContaining([1001, 1002, 1003, 1006, 1007, 1008]),
    );
  } finally {
    await connection.sendRequest("shutdown");
    await connection.sendNotification("exit");
    connection.dispose();
  }
});

test("tsplus-lsp shows types in .tsp files outside any tsconfig", async () => {
  const folder = join(root, "tests", "fixtures", "inferred");
  const connection = await startServer(folder, "tsplus-lsp");
  try {
    const { at } = await open(connection, join(folder, "scratch.tsp"));
    const hover = await connection.sendRequest<{ contents: { value: string } } | null>(
      "textDocument/hover",
      at("const value", "const ".length),
    );
    expect(hover?.contents.value).toContain(
      "const value: __tsp_Effect.Effect<number, never, never>",
    );
  } finally {
    await connection.sendRequest("shutdown");
    await connection.sendNotification("exit");
    connection.dispose();
  }
});
