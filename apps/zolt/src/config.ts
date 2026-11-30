import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_PORT = 4777;

export function zoltHome(): string {
  return process.env.ZOLT_HOME ?? join(homedir(), ".zoltbot");
}

export function serverUrl(): string {
  return process.env.ZOLT_URL ?? `http://127.0.0.1:${process.env.ZOLT_PORT ?? DEFAULT_PORT}`;
}

/** The token hooks and `zolt` send. Created on first use, readable only by you. */
export function readToken(create = false): string | null {
  if (process.env.ZOLT_TOKEN) return process.env.ZOLT_TOKEN;
  const file = join(zoltHome(), "token");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  if (!create) return null;
  mkdirSync(zoltHome(), { recursive: true });
  const token = randomBytes(24).toString("base64url");
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}

/** The `apps/zolt` folder, whether running from sources or the bundled CLI. */
export function appDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++) {
    const pkg = join(dir, "package.json");
    if (existsSync(pkg) && JSON.parse(readFileSync(pkg, "utf8")).name === "zolt") return dir;
    dir = dirname(dir);
  }
  throw new Error("Couldn’t find the zolt app folder");
}
