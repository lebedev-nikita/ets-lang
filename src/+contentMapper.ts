// TypeScript content mapper for `.tsp` files. TypeScript starts this process
// when a project lists TS Plus in `contentMappers` and runs with
// `--runExternalCode`. The options of that entry enable features.
import { runContentMapper } from "ts-content-mapper";
import { API } from "typescript/async";
import { type Features, parseOptions } from "./features.ts";
import { createTransformer } from "./transform.ts";

const api = new API();
const transform = createTransformer(api);

runContentMapper<unknown, Features>({
  diagnosticSource: "tsplus",
  openProject: ({ options }) => {
    const { features, diagnostics } = parseOptions(options);
    return { project: features, optionDiagnostics: [...diagnostics] };
  },
  transform: ({ content }, { project }) => transform(content, project ?? new Set()),
});
