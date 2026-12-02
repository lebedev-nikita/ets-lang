// Formats `.ets` documents with `ets-fmt` of the workspace's ets-lang package.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import * as vscode from "vscode";

/** Formats a `.ets` document with `ets-fmt`; problems go to `output`. */
export async function formatDocument(
  document: vscode.TextDocument,
  folder: vscode.WorkspaceFolder,
  output: vscode.OutputChannel,
): Promise<vscode.TextEdit[]> {
  const script = formatterScript(folder.uri.fsPath);
  if (script === undefined) {
    void vscode.window.showWarningMessage(
      "ETS-Lang formatting needs the ets-lang package in the workspace, or ets.formatterPath.",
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
    void vscode.window.showErrorMessage(`ETS-Lang could not format ${document.fileName}.`);
    return [];
  }
  const all = new vscode.Range(
    document.positionAt(0),
    document.positionAt(document.getText().length),
  );
  return [vscode.TextEdit.replace(all, result.stdout)];
}

/** The `ets-fmt` script: from `ets.formatterPath`, or the `bin` of the ets-lang package. */
function formatterScript(root: string): string | undefined {
  const configured = vscode.workspace.getConfiguration("ets").get<string>("formatterPath");
  if (configured !== undefined && configured !== "") return configured;
  try {
    // Resolution from the workspace also finds the package when the workspace is the package.
    const manifest = createRequire(join(root, "package.json")).resolve("ets-lang/package.json");
    const { bin } = JSON.parse(readFileSync(manifest, "utf8")) as { bin?: Record<string, string> };
    const script = bin?.["ets-fmt"];
    return script === undefined ? undefined : join(dirname(manifest), script);
  } catch {
    return undefined;
  }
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
