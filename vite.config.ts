/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Builds the SPA into dist/, which wrangler serves as static assets.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  test: {
    environment: "node",
    exclude: ["**/node_modules/**", "**/dist/**", "**/.{git,cache,temp,t3,wrangler}/**"],
    allowOnly: !process.env.CI,
    // Flaky tests are fixed, not retried.
    retry: 0,
  },
});
