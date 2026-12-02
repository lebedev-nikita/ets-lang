import { defineConfig } from "vite-plus";
import { tsplus } from "../../src/vite.ts";

export default defineConfig({
  plugins: [tsplus()],
  build: {
    ssr: "main.tsp",
    outDir: "dist",
    sourcemap: true,
  },
});
