// TypeScript content mapper for `.tsp` files. TypeScript starts this process
// when a project lists TS Plus in `contentMappers` and runs with
// `--runExternalCode`.
import { runContentMapper } from "ts-content-mapper";
import { API } from "typescript/async";
import { createTransformer } from "./transform.ts";

const api = new API();
const transform = createTransformer(api);

runContentMapper({
  diagnosticSource: "tsplus",
  transform: ({ content }) => transform(content),
});
