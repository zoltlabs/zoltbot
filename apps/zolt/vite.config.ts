import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: here("./web"),
  plugins: [react()],
  build: { outDir: here("./dist/web"), emptyOutDir: true },
  server: { fs: { allow: [here("../.."), here("../../packages/tokens")] } },
});
