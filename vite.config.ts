import { defineConfig } from "vite-plus";
import { ets } from "./src/vite.ts";

export default defineConfig({
  plugins: [ets()],
  test: {
    include: ["tests/**/*.test.ts", "examples/**/*.test.ets"],
  },
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {},
});
