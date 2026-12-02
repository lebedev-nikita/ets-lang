// The ets-lang package of the workspace.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export interface EtsLangPackage {
  /** The directory of the package. */
  readonly directory: string;
  readonly manifest: {
    readonly name: string;
    readonly version: string;
    readonly bin?: Readonly<Record<string, string>>;
    readonly typescript?: { readonly contentMapper?: Readonly<Record<string, unknown>> };
  };
}

/** The ets-lang package that the workspace at `root` resolves, if any. */
export function findEtsLang(root: string): EtsLangPackage | undefined {
  try {
    // Resolution from the workspace also finds the package when the workspace is the package.
    const path = createRequire(join(root, "package.json")).resolve("ets-lang/package.json");
    return {
      directory: dirname(path),
      manifest: JSON.parse(readFileSync(path, "utf8")) as EtsLangPackage["manifest"],
    };
  } catch {
    return undefined;
  }
}

/**
 * The `custom/setContentMapperContributions` parameters that run the content
 * mapper of `etsLang` for `.ets` files outside any tsconfig, in inferred projects.
 */
export function inferredProjectContributions({ directory, manifest }: EtsLangPackage) {
  const contentMapper = manifest.typescript?.contentMapper;
  if (contentMapper === undefined) return undefined;
  return {
    contributions: [
      {
        contributorId: manifest.name,
        extensions: [".ets"],
        inferredProjectContribution: {
          options: {},
          // `exec` is relative to the package.
          manifest: {
            ...contentMapper,
            name: manifest.name,
            version: manifest.version,
            cwd: directory,
          },
        },
      },
    ],
    openDocuments: [],
  };
}
