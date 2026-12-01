import type { BunPlugin } from "bun";
import { createCompiler, formatDiagnostic, withInlineSourceMap } from "./compile.ts";

/** Bun plugin that runs and bundles `.ets` files. */
export function etsPlugin(): BunPlugin {
  return {
    name: "ets-lang",
    setup(build) {
      const { compile } = createCompiler();
      build.onLoad({ filter: /\.ets$/ }, async ({ path }) => {
        const source = await Bun.file(path).text();
        const { code, map, diagnostics } = await compile(source, path);
        if (diagnostics.length > 0) {
          throw new SyntaxError(
            diagnostics.map((d) => formatDiagnostic(path, source, d)).join("\n"),
          );
        }
        return { contents: withInlineSourceMap(code, map), loader: "ts" };
      });
    },
  };
}
