// Formats `.tsp` documents with `tsplus-fmt` of the workspace's tsplus package.
import { spawn } from "node:child_process";
import { join } from "node:path";
import * as vscode from "vscode";
import { findTsPlus } from "./package.ts";

/** Formats a `.tsp` document with `tsplus-fmt`; problems go to `output`. */
export async function formatDocument(
  document: vscode.TextDocument,
  folder: vscode.WorkspaceFolder,
  output: vscode.OutputChannel,
): Promise<vscode.TextEdit[]> {
  const script = formatterScript(folder.uri.fsPath);
  if (script === undefined) {
    void vscode.window.showWarningMessage(
      "TS Plus formatting needs the tsplus package in the workspace, or tsplus.formatterPath.",
    );
    return [];
  }
  const result = await run(
    "node",
    [script, "--stdin-filepath", document.uri.fsPath],
    folder.uri.fsPath,
    document.getText(),
  );
  if (result.code !== 0) {
    output.appendLine(result.stderr);
    void vscode.window.showErrorMessage(`TS Plus could not format ${document.fileName}.`);
    return [];
  }
  const all = new vscode.Range(
    document.positionAt(0),
    document.positionAt(document.getText().length),
  );
  return [vscode.TextEdit.replace(all, result.stdout)];
}

/** The `tsplus-fmt` script: from `tsplus.formatterPath`, or the `bin` of the tsplus package. */
function formatterScript(root: string): string | undefined {
  const configured = vscode.workspace.getConfiguration("tsplus").get<string>("formatterPath");
  if (configured !== undefined && configured !== "") return configured;
  const tsPlus = findTsPlus(root);
  const script = tsPlus?.manifest.bin?.["tsplus-fmt"];
  return tsPlus === undefined || script === undefined ? undefined : join(tsPlus.directory, script);
}

function run(command: string, args: readonly string[], cwd: string, input: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(command, args, { cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", (error) => resolve({ code: null, stdout, stderr: String(error) }));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}
