// TypeScript content mapper for `.ets` files. TypeScript starts this process
// when a project lists ETS-Lang in `contentMappers` and runs with
// `--runExternalCode`.
import { runContentMapper } from "ts-content-mapper";
import { API } from "typescript/sync";
import { createTransformer } from "./transform.ts";

const api = new API();
const transform = createTransformer(api);

runContentMapper({
  diagnosticSource: "ets",
  transform: ({ content }) => transform(content),
});

process.on("exit", () => api.close());
