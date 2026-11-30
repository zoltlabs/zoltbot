import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PORT, appDir as findAppDir, readToken, zoltHome } from "../config.js";
import { createApp } from "./api.js";
import { openDb } from "./db.js";
import { Hooks } from "./hooks.js";
import { Runner } from "./runner.js";
import { Store } from "./store.js";
import { claudeAsk, Zolt } from "./zolt.js";

export async function serve(opts: { port?: number; dev?: boolean } = {}): Promise<void> {
  const appDir = findAppDir();
  const port = opts.port ?? Number(process.env.ZOLT_PORT ?? DEFAULT_PORT);
  const token = readToken(true) as string;
  const url = `http://127.0.0.1:${port}`;
  const store = new Store(openDb(join(zoltHome(), "zoltbot.db")));
  const zolt = new Zolt(store, process.env.ZOLT_NO_MODEL ? null : claudeAsk());
  const hooks = new Hooks(store, zolt);
  const runner = new Runner(store, zolt, { env: { ZOLT_URL: url, ZOLT_TOKEN: token } });
  const webDir = join(appDir, "dist", "web");
  const handle = createApp({
    store,
    zolt,
    hooks,
    runner,
    token,
    ...(opts.dev ? {} : { webDir }),
    info: () => ({
      url,
      zoltCommand: join(appDir, "bin", "zolt.mjs"),
      hooksInstalled: hooksInstalled(),
    }),
  });

  let vite: {
    middlewares: (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
  } | null = null;
  if (opts.dev) {
    const { createServer: createVite } = await import("vite");
    vite = await createVite({
      configFile: join(appDir, "vite.config.ts"),
      server: { middlewareMode: true },
      appType: "spa",
    });
  } else if (!existsSync(join(webDir, "index.html"))) {
    console.warn(
      "The web app isn’t built yet. Run `pnpm build`, or `pnpm dev` while working on it.",
    );
  }

  const server = createServer((req, res) => {
    void handle(req, res, () => {
      if (vite) vite.middlewares(req, res, () => res.writeHead(404).end());
      else res.writeHead(404).end();
    });
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`Zoltbot is running at ${url}`);
  });
  const shutdown = () => {
    runner.stopAll();
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

function hooksInstalled(): boolean {
  try {
    const raw = readFileSync(join(homedir(), ".claude", "settings.json"), "utf8");
    return /zolt\.mjs hook/.test(raw);
  } catch {
    return false;
  }
}
