#!/usr/bin/env node
// `tsplus-lsp`: the TypeScript 7.1 language server of the project, with the
// TS Plus content mapper also for `.tsp` files outside any tsconfig.
//
//   tsplus-lsp [args...]    runs `tsc --lsp --stdio [args...]` of the TypeScript
//                        installation that the current directory resolves, or of
//                        the one that tsplus depends on.
//
// TypeScript runs the content mappers of a tsconfig only for the files of its
// project. Other files belong to inferred projects, which use the content
// mappers that the editor registers with `custom/setContentMapperContributions`.
// Editors that cannot send it, such as Zed, start this command instead of
// `tsc`: it forwards messages in both directions and registers the TS Plus
// content mapper once the client has initialized the server.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";

/** The `id` of the registration request, whose response is not forwarded to the client. */
const REQUEST_ID = "tsplus/setContentMapperContributions";

const packageRoot = join(import.meta.dirname, "..");
const server = spawn(process.execPath, [findTsc(), "--lsp", "--stdio", ...process.argv.slice(2)], {
  stdio: ["pipe", "pipe", "inherit"],
});
server.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal === null ? 1 : 128);
  process.stdin.destroy();
});
process.stdin.on("end", () => server.stdin.end());

forwardMessages(process.stdin, server.stdin, (message, forward) => {
  forward();
  if (message.method === "initialized") {
    write(server.stdin, {
      jsonrpc: "2.0",
      id: REQUEST_ID,
      method: "custom/setContentMapperContributions",
      params: { contributions: [contribution()], openDocuments: [] },
    });
  }
});
forwardMessages(server.stdout, process.stdout, (message, forward) => {
  if (message.id !== REQUEST_ID) forward();
  else if (message.error !== undefined) {
    console.error(
      `tsplus-lsp: could not register the content mapper: ${JSON.stringify(message.error)}`,
    );
  }
});

/** The `tsc` launcher of the TypeScript that the project resolves, or of the one of tsplus. */
function findTsc(): string {
  for (const from of [join(process.cwd(), "package.json"), join(packageRoot, "package.json")]) {
    try {
      return join(dirname(createRequire(from).resolve("typescript/package.json")), "bin", "tsc");
    } catch {
      // Not resolvable from here.
    }
  }
  throw new Error("tsplus-lsp: TypeScript 7.1 or later is not installed");
}

/** The TS Plus content mapper for inferred projects, from the manifest in `package.json`. */
function contribution() {
  const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
    name: string;
    version: string;
    typescript: { contentMapper: Record<string, unknown> };
  };
  return {
    contributorId: manifest.name,
    extensions: [".tsp"],
    inferredProjectContribution: {
      options: {},
      manifest: {
        ...manifest.typescript.contentMapper,
        name: manifest.name,
        version: manifest.version,
        // `exec` is relative to the package.
        cwd: packageRoot,
      },
    },
  };
}

interface Message {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly error?: unknown;
}

/**
 * Forwards LSP messages from `input` to `output`. Messages that may matter go to
 * `handle`, which forwards them with `forward`.
 */
function forwardMessages(
  input: Readable,
  output: Writable,
  handle: (message: Message, forward: () => void) => void,
) {
  let buffer = Buffer.alloc(0);
  input.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const length = /content-length:\s*(\d+)/i.exec(buffer.subarray(0, headerEnd).toString());
      if (length === null) throw new Error("tsplus-lsp: a message has no Content-Length header");
      const end = headerEnd + 4 + Number(length[1]);
      if (buffer.length < end) return;
      const body = buffer.subarray(headerEnd + 4, end);
      // Only messages that mention the method or the id are parsed.
      const text = body.toString();
      const message = buffer.subarray(0, end);
      const forward = () => output.write(message);
      if (text.includes('"initialized"') || text.includes(REQUEST_ID)) {
        handle(JSON.parse(text) as Message, forward);
      } else forward();
      buffer = buffer.subarray(end);
    }
  });
}

function write(output: Writable, message: unknown) {
  const body = Buffer.from(JSON.stringify(message));
  output.write(`Content-Length: ${body.length}\r\n\r\n`);
  output.write(body);
}
