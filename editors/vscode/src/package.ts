// The tsplus package of the workspace.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export interface TsPlusPackage {
  /** The directory of the package. */
  readonly directory: string;
  readonly manifest: {
    readonly name: string;
    readonly version: string;
    readonly bin?: Readonly<Record<string, string>>;
    readonly typescript?: { readonly contentMapper?: Readonly<Record<string, unknown>> };
  };
}

/** The tsplus package that the workspace at `root` resolves, if any. */
export function findTsPlus(root: string): TsPlusPackage | undefined {
  try {
    // Resolution from the workspace also finds the package when the workspace is the package.
    const path = createRequire(join(root, "package.json")).resolve("tsplus/package.json");
    return {
      directory: dirname(path),
      manifest: JSON.parse(readFileSync(path, "utf8")) as TsPlusPackage["manifest"],
    };
  } catch {
    return undefined;
  }
}

/**
 * The `custom/setContentMapperContributions` parameters that run the content
 * mapper of `tsPlus` for `.tsp` files outside any tsconfig, in inferred projects.
 */
export function inferredProjectContributions({ directory, manifest }: TsPlusPackage) {
  const contentMapper = manifest.typescript?.contentMapper;
  if (contentMapper === undefined) return undefined;
  return {
    contributions: [
      {
        contributorId: manifest.name,
        extensions: [".tsp"],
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
