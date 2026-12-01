// Registers the `.ets` plugin for the Bun runtime:
// `bun --preload ets-lang/bun-preload main.ets`, or `preload` in `bunfig.toml`.
import { etsPlugin } from "./bun.ts";

await Bun.plugin(etsPlugin());
