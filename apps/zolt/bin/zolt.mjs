#!/usr/bin/env node
// Uses the bundled CLI when it is built, so hooks start fast; falls back to the sources.
import { existsSync } from "node:fs";

const built = new URL("../dist/cli.mjs", import.meta.url);
let mod;
if (existsSync(built)) {
  mod = await import(built.href);
} else {
  // Loaded here so older Node versions can still run the bundled CLI.
  const { register } = await import("node:module");
  register("tsx/esm", import.meta.url);
  mod = await import(new URL("../src/cli/main.ts", import.meta.url).href);
}
try {
  const code = await mod.main(process.argv.slice(2));
  if (code >= 0) process.exitCode = code;
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
