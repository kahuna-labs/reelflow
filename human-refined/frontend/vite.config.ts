import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig(({ mode }) => ({
  root,
  base: loadEnv(mode, root).VITE_APP_BASE_PATH || "/",
  build: {
    outDir: "../.build/browser",
    emptyOutDir: true,
  },
}));
