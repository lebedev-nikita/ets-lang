// VS Code support for TS Plus: `.tsp` files are checked by the TypeScript
// 7.1 language server of the workspace, which runs the TS Plus content mapper,
// and formatted by `tsplus-fmt` of the workspace.
import { existsSync } from "node:fs";
import * as vscode from "vscode";
import {
  LanguageClient,
  type LanguageClientOptions,
  RevealOutputChannelOn,
  type ServerOptions,
  type StaticFeature,
  TransportKind,
} from "vscode-languageclient/node";
import { formatDocument } from "./format.ts";
import { findTsPlus, inferredProjectContributions } from "./package.ts";

let client: LanguageClient | undefined;

/**
 * Turns off dynamic registration of document features. When the client
 * supports it, the server registers every feature for mapped extensions such as
 * `**\/*.tsp` in addition to its static capabilities, and the client would use
 * both: each hover would show twice. The static capabilities apply to the
 * document selector of the client, which already covers `.tsp` files.
 * Registered after the built-in features, so it runs last.
 */
const staticCapabilitiesOnly: StaticFeature = {
  fillClientCapabilities(capabilities) {
    for (const feature of Object.values(capabilities.textDocument ?? {})) {
      if (typeof feature === "object" && feature !== null && "dynamicRegistration" in feature) {
        feature.dynamicRegistration = false;
      }
    }
  },
  initialize() {},
  getState: () => ({ kind: "static" }),
  clear() {},
};

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (folder === undefined) return;

  const output = vscode.window.createOutputChannel("TS Plus");
  context.subscriptions.push(output);

  const configured = vscode.workspace.getConfiguration("tsplus").get<string>("typescriptPath");
  const tsc =
    configured !== undefined && configured !== ""
      ? configured
      : vscode.Uri.joinPath(folder.uri, "node_modules", "typescript", "bin", "tsc").fsPath;
  if (!existsSync(tsc)) {
    void vscode.window.showWarningMessage(
      `TS Plus needs TypeScript 7.1 or later: ${tsc} was not found. Install typescript in the workspace or set tsplus.typescriptPath.`,
    );
    // Without the language server, tsplus-fmt still formats documents.
    context.subscriptions.push(
      vscode.languages.registerDocumentFormattingEditProvider(
        { language: "tsplus" },
        { provideDocumentFormattingEdits: (document) => formatDocument(document, folder, output) },
      ),
    );
    return;
  }

  // The launcher is a Node module; VS Code runs it with its own Node runtime.
  // The client adds `--stdio` for the stdio transport.
  const serverOptions: ServerOptions = {
    module: tsc,
    args: ["--lsp"],
    transport: TransportKind.stdio,
  };
  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ scheme: "file", language: "tsplus" }],
    // Content mappers run only with `runExternalCode`, because they execute
    // code from the workspace. The extension runs only in trusted workspaces.
    initializationOptions: { runExternalCode: true },
    // The TypeScript formatter would format the translated code: `.tsp`
    // documents are formatted by tsplus-fmt instead, and not by ranges.
    middleware: {
      provideDocumentFormattingEdits: (document) => formatDocument(document, folder, output),
      provideDocumentRangeFormattingEdits: () => [],
      provideOnTypeFormattingEdits: () => [],
    },
  };

  client = new LanguageClient("tsplus", "TS Plus (TypeScript)", serverOptions, {
    ...clientOptions,
    outputChannel: output,
    // Requests for a `.tsp` file outside any project fail with "no project
    // found"; they are logged to the output channel instead of notifications.
    revealOutputChannelOn: RevealOutputChannelOn.Never,
  });
  client.registerFeature(staticCapabilitiesOnly);
  context.subscriptions.push(client);
  await client.start();

  // The content mappers of a tsconfig run only for the files of its project.
  // Other `.tsp` files belong to inferred projects, which use the content
  // mappers that the client registers.
  const tsPlus = findTsPlus(folder.uri.fsPath);
  const contributions = tsPlus === undefined ? undefined : inferredProjectContributions(tsPlus);
  if (contributions !== undefined) {
    await client
      .sendRequest("custom/setContentMapperContributions", contributions)
      .catch((error: unknown) => {
        output.appendLine(
          `Could not register the content mapper for inferred projects: ${String(error)}`,
        );
      });
  }
}

export async function deactivate(): Promise<void> {
  await client?.stop();
}
