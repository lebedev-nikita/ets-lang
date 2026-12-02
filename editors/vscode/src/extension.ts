// VS Code support for ETS-Lang: `.ets` files are checked by the TypeScript
// 7.1 language server of the workspace, which runs the ETS-Lang content mapper,
// and formatted by `ets-fmt` of the workspace.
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
import { findEtsLang, inferredProjectContributions } from "./package.ts";

let client: LanguageClient | undefined;

/**
 * Turns off dynamic registration of document features. When the client
 * supports it, the server registers every feature for mapped extensions such as
 * `**\/*.ets` in addition to its static capabilities, and the client would use
 * both: each hover would show twice. The static capabilities apply to the
 * document selector of the client, which already covers `.ets` files.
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

  const output = vscode.window.createOutputChannel("ETS-Lang");
  context.subscriptions.push(output);

  const configured = vscode.workspace.getConfiguration("ets").get<string>("typescriptPath");
  const tsc =
    configured !== undefined && configured !== ""
      ? configured
      : vscode.Uri.joinPath(folder.uri, "node_modules", "typescript", "bin", "tsc").fsPath;
  if (!existsSync(tsc)) {
    void vscode.window.showWarningMessage(
      `ETS-Lang needs TypeScript 7.1 or later: ${tsc} was not found. Install typescript in the workspace or set ets.typescriptPath.`,
    );
    // Without the language server, ets-fmt still formats documents.
    context.subscriptions.push(
      vscode.languages.registerDocumentFormattingEditProvider(
        { language: "ets" },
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
    documentSelector: [{ scheme: "file", language: "ets" }],
    // Content mappers run only with `runExternalCode`, because they execute
    // code from the workspace. The extension runs only in trusted workspaces.
    initializationOptions: { runExternalCode: true },
    // The TypeScript formatter would format the translated code: `.ets`
    // documents are formatted by ets-fmt instead, and not by ranges.
    middleware: {
      provideDocumentFormattingEdits: (document) => formatDocument(document, folder, output),
      provideDocumentRangeFormattingEdits: () => [],
      provideOnTypeFormattingEdits: () => [],
    },
  };

  client = new LanguageClient("ets", "ETS-Lang (TypeScript)", serverOptions, {
    ...clientOptions,
    outputChannel: output,
    // Requests for a `.ets` file outside any project fail with "no project
    // found"; they are logged to the output channel instead of notifications.
    revealOutputChannelOn: RevealOutputChannelOn.Never,
  });
  client.registerFeature(staticCapabilitiesOnly);
  context.subscriptions.push(client);
  await client.start();

  // The content mappers of a tsconfig run only for the files of its project.
  // Other `.ets` files belong to inferred projects, which use the content
  // mappers that the client registers.
  const etsLang = findEtsLang(folder.uri.fsPath);
  const contributions = etsLang === undefined ? undefined : inferredProjectContributions(etsLang);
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
