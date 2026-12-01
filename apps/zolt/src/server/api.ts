import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import type { AgentKind, Option, PostKind, Settings } from "../types.js";
import { toAgentOutput, toHookInput } from "./agents.js";
import type { Hooks } from "./hooks.js";
import type { Runner } from "./runner.js";
import { dayKey, type Store } from "./store.js";
import type { Zolt } from "./zolt.js";

export interface AppDeps {
  store: Store;
  zolt: Zolt;
  hooks: Hooks;
  runner: Runner;
  token: string;
  /** Folder with the built web app; omitted in dev, where Vite serves it. */
  webDir?: string;
  /** Extra info for the Connect page. */
  info?: () => Record<string, unknown>;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const POST_KINDS: PostKind[] = ["update", "question", "blocked", "done"];
const AGENTS: AgentKind[] = ["claude", "codex", "cursor", "grok", "antigravity", "sched", "other"];

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".json": "application/json",
};

function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body ?? {});
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(json);
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new HttpError(413, "Body too large");
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "Body must be JSON");
  }
}

function text(v: unknown, field: string, max = 20_000): string {
  if (typeof v !== "string" || !v.trim()) throw new HttpError(400, `${field} is required`);
  return v.trim().slice(0, max);
}

function optText(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function options(v: unknown): Option[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((o) =>
      typeof o === "string"
        ? { label: o }
        : o && typeof o === "object" && typeof (o as Option).label === "string"
          ? {
              label: (o as Option).label,
              ...(typeof (o as Option).detail === "string" ? { detail: (o as Option).detail } : {}),
            }
          : null,
    )
    .filter((o): o is Option => o !== null)
    .slice(0, 8);
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** Hooks and `zolt` send the token. The web app on the same local origin needs none. */
export function allowed(req: IncomingMessage, token: string): boolean {
  const auth = req.headers.authorization ?? "";
  if (auth) return auth.startsWith("Bearer ") && sameToken(auth.slice(7), token);
  const host = req.headers.host ?? "";
  if (!LOCAL_HOST.test(host)) return false;
  if (req.method === "GET" || req.method === "HEAD") {
    const site = req.headers["sec-fetch-site"];
    return site === undefined || site === "same-origin" || site === "none";
  }
  return req.headers.origin === `http://${host}`;
}

export function createApp(deps: AppDeps) {
  const { store, zolt, hooks, runner } = deps;
  const waiters = new Set<() => void>();
  store.onChange(() => {
    for (const w of waiters) w();
  });

  function afterReply(taskId: string): void {
    runner.reply(taskId);
  }

  async function resolveTask(body: Record<string, unknown>): Promise<string> {
    const taskId = optText(body.task);
    if (taskId && store.task(taskId)) return store.task(taskId)?.id as string;
    const sessionId = optText(body.session);
    const session = sessionId ? store.session(sessionId) : undefined;
    if (session) return session.taskId;
    const cwd = optText(body.cwd);
    const nearby = !sessionId && cwd ? store.runningSessionIn(cwd) : undefined;
    if (nearby) return nearby.taskId;
    const agent = AGENTS.includes(body.agent as AgentKind) ? (body.agent as AgentKind) : "other";
    const task = await zolt.newTask({
      cwd: optText(body.cwd) ?? null,
      agent,
      title: optText(body.title) ?? null,
    });
    if (sessionId) {
      store.upsertSession({
        id: sessionId,
        taskId: task.id,
        agent,
        cwd: optText(body.cwd) ?? null,
      });
    }
    return task.id;
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? "GET";
    const parts = url.pathname.split("/").filter(Boolean).slice(1);
    const [a, id, b] = parts;
    const route = `${method} /${a ?? ""}${id ? "/:id" : ""}${b ? `/${b}` : ""}`;

    if (route === "GET /events") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      res.write("retry: 2000\n\n");
      let timer: NodeJS.Timeout | null = null;
      const off = store.onChange(() => {
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          res.write(`data: ${JSON.stringify({ type: "changed", at: Date.now() })}\n\n`);
        }, 150);
      });
      const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
      req.on("close", () => {
        off();
        clearInterval(ping);
        if (timer) clearTimeout(timer);
      });
      return;
    }

    const body = method === "POST" ? await readBody(req) : {};
    const need = <T>(v: T | undefined, what = "Not found"): T => {
      if (v === undefined || v === null) throw new HttpError(404, what);
      return v;
    };

    switch (route) {
      // ----- agents -----
      case "POST /hook": {
        const agent = AGENTS.includes(body.agent as AgentKind)
          ? (body.agent as AgentKind)
          : "claude";
        const input = toHookInput(agent, body);
        const out = input ? await hooks.handle(input) : null;
        return send(res, 200, toAgentOutput(agent, body, out));
      }
      case "POST /posts": {
        const taskId = await resolveTask(body);
        const kind = POST_KINDS.includes(body.kind as PostKind)
          ? (body.kind as PostKind)
          : "update";
        const named = optText(body.session);
        const cwd = optText(body.cwd);
        const session =
          (named && store.session(named)) ||
          (!named && cwd ? store.runningSessionIn(cwd) : undefined);
        const agent =
          session?.agent ??
          (AGENTS.includes(body.agent as AgentKind) ? (body.agent as AgentKind) : "claude");
        const post = store.addPost({
          taskId,
          sessionId: session && session.taskId === taskId ? session.id : null,
          agent,
          kind,
          text: text(body.text, "text", 4000),
          options: options(body.options),
          link: optText(body.link) ?? null,
        });
        if (kind === "done") store.setDone(taskId, true);
        return send(res, 201, post);
      }
      case "GET /posts/:id/wait": {
        const timeout = Math.min(Number(url.searchParams.get("timeout") ?? 60), 300) * 1000;
        const check = () => store.post(id as string);
        need(check());
        const answered = () => {
          const p = check();
          return p && (p.answer !== null || p.replies.some((r) => r.from === "you"));
        };
        if (!answered()) {
          await new Promise<void>((resolve) => {
            const done = () => {
              if (!answered()) return;
              waiters.delete(done);
              clearTimeout(t);
              resolve();
            };
            const t = setTimeout(() => {
              waiters.delete(done);
              resolve();
            }, timeout);
            waiters.add(done);
            req.on("close", () => {
              waiters.delete(done);
              clearTimeout(t);
              resolve();
            });
          });
        }
        const p = need(check());
        const reply = p.answer ?? p.replies.find((r) => r.from === "you")?.text ?? null;
        if (reply !== null) {
          store.markSeen(p.replies.filter((r) => r.from === "you").map((r) => r.id));
        }
        return send(res, 200, { answer: reply });
      }
      case "GET /inbox": {
        const session = url.searchParams.get("session");
        const cwd = url.searchParams.get("cwd");
        const taskId =
          url.searchParams.get("task") ??
          (session
            ? store.session(session)?.taskId
            : cwd
              ? store.runningSessionIn(cwd)?.taskId
              : undefined);
        if (!taskId) return send(res, 200, { replies: [] });
        const pending = store.pendingReplies(taskId);
        store.markSeen(pending.map((r) => r.id));
        return send(res, 200, { replies: pending });
      }

      // ----- web app reads -----
      case "GET /feed":
        return send(
          res,
          200,
          store.feed({
            projectId: url.searchParams.get("project") || undefined,
            limit: Math.min(Number(url.searchParams.get("limit") ?? 60) || 60, 200),
          }),
        );
      case "GET /live":
        return send(res, 200, store.live());
      case "GET /tasks/:id":
        return send(res, 200, need(store.taskDetail(id as string)));
      case "GET /today": {
        const date = url.searchParams.get("date") ?? dayKey(Date.now());
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "date must be YYYY-MM-DD");
        return send(res, 200, store.today(date, await zolt.summary(date)));
      }
      case "GET /organize":
        return send(res, 200, store.organize());
      case "GET /settings":
        return send(res, 200, store.settings());
      case "GET /projects":
        return send(res, 200, store.projects());
      case "GET /connect":
        return send(res, 200, { ...(deps.info?.() ?? {}), settings: store.settings() });
      case "POST /token":
        return send(res, 200, { token: deps.token });

      // ----- web app writes -----
      case "POST /settings":
        return send(res, 200, store.setSettings(body as Partial<Settings>));
      case "POST /tasks": {
        const prompt = text(body.prompt, "prompt");
        const projectId = optText(body.projectId);
        const folder =
          optText(body.folder) ?? (projectId ? store.project(projectId)?.folder : null);
        if (!folder) throw new HttpError(400, "Pick a project with a folder, or give a folder");
        if (!existsSync(folder)) throw new HttpError(400, `Folder not found: ${folder}`);
        const task = await runner.start({
          prompt,
          folder,
          ...(projectId ? { projectId } : {}),
          ...(optText(body.name) ? { name: optText(body.name) as string } : {}),
        });
        return send(res, 201, store.taskView(task));
      }
      case "POST /tasks/:id": {
        const task = need(store.task(id as string));
        if (optText(body.projectId)) zolt.moveTask(task.id, optText(body.projectId) as string);
        if (optText(body.newProject)) {
          const p = store.createProject(optText(body.newProject) as string, null);
          zolt.moveTask(task.id, p.id);
        }
        store.updateTask(task.id, {
          ...(optText(body.name) ? { name: optText(body.name) as string } : {}),
          ...("area" in body ? { area: optText(body.area) ?? null } : {}),
        });
        return send(res, 200, store.taskView(need(store.task(task.id))));
      }
      case "POST /tasks/:id/done":
        need(store.task(id as string));
        store.setDone(id as string, body.done !== false);
        return send(res, 200, {});
      case "POST /tasks/:id/open":
        need(store.task(id as string));
        if (!runner.openInApp(id as string))
          throw new HttpError(409, "This task has no session yet");
        return send(res, 200, {});
      case "POST /tasks/:id/stop":
        return send(res, 200, { stopped: runner.stop(id as string) });
      case "POST /tasks/:id/reply": {
        const task = need(store.task(id as string));
        store.addReply({ taskId: task.id, from: "you", text: text(body.text, "text") });
        afterReply(task.id);
        return send(res, 201, {});
      }
      case "POST /tasks/:id/merge": {
        const into = need(store.task(text(body.into, "into")));
        store.mergeTask(id as string, into.id);
        return send(res, 200, {});
      }
      case "POST /posts/:id/like":
        need(store.post(id as string));
        store.like(id as string, body.liked !== false);
        return send(res, 200, {});
      case "POST /posts/:id/reply": {
        const post = need(store.post(id as string));
        store.addReply({
          postId: post.id,
          taskId: post.taskId,
          from: "you",
          text: text(body.text, "text"),
        });
        afterReply(post.taskId);
        return send(res, 201, need(store.post(post.id)));
      }
      case "POST /posts/:id/answer": {
        const post = need(store.answer(id as string, text(body.answer, "answer", 2000)));
        afterReply(post.taskId);
        return send(res, 200, post);
      }
      case "POST /posts/:id/decide":
        need(store.post(id as string)?.proposal ?? undefined);
        zolt.decide(id as string, body.yes !== false);
        return send(res, 200, {});
      case "POST /proposals/approve-all":
        for (const p of store.organize().proposals) zolt.decide(p.id, true);
        return send(res, 200, {});
      case "POST /rules": {
        const rule = store.addRule({
          text: text(body.text, "text", 300),
          folder: optText(body.folder) ?? null,
          projectId: optText(body.projectId) ?? null,
        });
        return send(res, 201, rule);
      }
      case "POST /rules/:id/delete":
        store.deleteRule(id as string);
        return send(res, 200, {});
      case "POST /projects":
        return send(
          res,
          201,
          store.createProject(text(body.name, "name", 80), optText(body.folder) ?? null),
        );
      case "POST /projects/:id":
        need(store.project(id as string));
        store.renameProject(id as string, text(body.name, "name", 80));
        return send(res, 200, {});
      default:
        throw new HttpError(404, "Not found");
    }
  }

  function serveStatic(res: ServerResponse, pathname: string): boolean {
    if (!deps.webDir) return false;
    const rel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
    let file = join(deps.webDir, rel);
    if (!file.startsWith(deps.webDir) || !existsSync(file) || rel === "/" || !extname(file)) {
      file = join(deps.webDir, "index.html");
    }
    if (!existsSync(file)) return false;
    res.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "cache-control": file.includes("/assets/")
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    });
    res.end(readFileSync(file));
    return true;
  }

  return async function handle(
    req: IncomingMessage,
    res: ServerResponse,
    next?: () => void,
  ): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!url.pathname.startsWith("/api/")) {
      if (serveStatic(res, url.pathname)) return;
      if (next) return next();
      res.writeHead(404).end();
      return;
    }
    if (!allowed(req, deps.token)) return send(res, 403, { error: "Not allowed" });
    try {
      await api(req, res, url);
    } catch (err) {
      if (res.headersSent) return;
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      console.error(err);
      send(res, 500, { error: "Something went wrong on the Zoltbot server" });
    }
  };
}
