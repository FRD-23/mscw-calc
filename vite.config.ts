import { defineConfig } from "vitest/config";

// base "./" keeps every asset path relative, so the built site works both on
// GitHub Pages (https://<user>.github.io/<repo>/) and when opened from a folder.
export default defineConfig({
  base: "./",
  build: { outDir: "dist", sourcemap: true },
  test: { globals: true, include: ["tests/**/*.test.ts"] },
});
