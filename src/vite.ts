import { type Plugin, transformWithOxc } from "vite";
import { createCompiler, formatDiagnostic } from "./compile.ts";

/** Vite plugin that compiles `.tsp` files for development, builds and tests. */
export function tsplus(): Plugin {
  const compiler = createCompiler();
  return {
    name: "tsplus",
    enforce: "pre",
    async transform(source, id) {
      const fileName = id.split("?", 1)[0] ?? id;
      if (!fileName.endsWith(".tsp")) return undefined;

      const { code, map, diagnostics } = await compiler.compile(source, fileName);
      const [first] = diagnostics;
      if (first !== undefined) {
        this.error({
          message: formatDiagnostic(fileName, source, first),
          id: fileName,
          pos: first.start,
        });
      }
      // Vite strips types only from files with TypeScript extensions.
      const stripped = await transformWithOxc(
        code,
        `${fileName}.ts`,
        { lang: "ts", sourcemap: true },
        map,
      );
      return { code: stripped.code, map: stripped.map };
    },
    async buildEnd() {
      await compiler.close();
    },
  };
}
