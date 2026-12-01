import { defineConfig } from "vite-plus";
import { ets } from "../../src/vite.ts";

export default defineConfig({
  plugins: [ets()],
  build: {
    ssr: "main.ets",
    outDir: "dist",
    sourcemap: true,
  },
});
