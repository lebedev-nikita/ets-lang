// Registers the `.tsp` plugin for the Bun runtime:
// `bun --preload tsplus/bun-preload main.tsp`, or `preload` in `bunfig.toml`.
import { tsPlusPlugin } from "./bun.ts";

await Bun.plugin(tsPlusPlugin());
