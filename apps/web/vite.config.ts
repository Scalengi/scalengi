import { defaultClientConditions, defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { hostModules } from "./host-modules.js";
// `--mode core` removes every optional module of the Core, through the composition
// conditions of package.json. Separately distributed extensions are never compiled in:
// the shell loads them at run time (ADR 0031).
export default defineConfig(({ mode }) => ({
  plugins: [react(), hostModules()],
  resolve: {
    conditions:
      mode === "core"
        ? ["scalengi-core", ...defaultClientConditions]
        : [...defaultClientConditions],
  },
  // Source maps tell scripts/browser-coverage.mjs which lines ran; never in a release.
  build: { sourcemap: process.env["SCALENGI_COVERAGE"] ? "hidden" : false },
  server: {
    port: 3000,
    strictPort: true,
    proxy: {
      "/api": "http://127.0.0.1:4000",
      "/extensions": "http://127.0.0.1:4000",
      "/health": "http://127.0.0.1:4000",
    },
  },
}));
