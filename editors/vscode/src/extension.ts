// VS Code support for ETS-Lang: `.ets` files are checked by the TypeScript
// 7.1 language server of the workspace, which runs the ETS-Lang content mapper.
import { existsSync } from "node:fs";
import * as vscode from "vscode";
import {
  LanguageClient,
  type LanguageClientOptions,
  type ServerOptions,
  TransportKind,
} from "vscode-languageclient/node";

let client: LanguageClient | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (folder === undefined) return;

  const configured = vscode.workspace.getConfiguration("ets").get<string>("typescriptPath");
  const tsc =
    configured !== undefined && configured !== ""
      ? configured
      : vscode.Uri.joinPath(folder.uri, "node_modules", "typescript", "bin", "tsc").fsPath;
  if (!existsSync(tsc)) {
    void vscode.window.showWarningMessage(
      `ETS-Lang needs TypeScript 7.1 or later: ${tsc} was not found. Install typescript in the workspace or set ets.typescriptPath.`,
    );
    return;
  }

  // The launcher is a Node module; VS Code runs it with its own Node runtime.
  const serverOptions: ServerOptions = {
    module: tsc,
    args: ["--lsp", "--stdio"],
    transport: TransportKind.stdio,
  };
  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ scheme: "file", language: "ets" }],
    // Content mappers run only with `runExternalCode`, because they execute
    // code from the workspace. The extension runs only in trusted workspaces.
    initializationOptions: { runExternalCode: true },
  };

  client = new LanguageClient("ets", "ETS-Lang (TypeScript)", serverOptions, clientOptions);
  context.subscriptions.push(client);
  await client.start();
}

export async function deactivate(): Promise<void> {
  await client?.stop();
}
