// `zolt`: run the server, post from an agent, and relay Claude Code hooks.

import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { appDir, readToken, serverUrl } from "../config.js";

const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PostToolUse",
  "Notification",
  "Stop",
  "SessionEnd",
] as const;

const HELP = `Usage: zolt <command>

  serve [--dev] [--port N]     Run the Zoltbot server and web app
  post <text>                  Post an update to the feed
       --blocked | --done      Post as blocked or done instead
       --link <url>            Attach a link
  ask <question> --option A --option B [--timeout 600]
                               Post a question and print the answer
  inbox                        Print new replies for this session
  connect [--install]          Show, or add, the Claude Code hooks
  status                       Check that the server is running
  hook [--agent claude]        Relay a hook event (Claude Code runs this)
`;

async function call(
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number } = {},
) {
  const token = readToken();
  if (!token) throw new Error("No Zoltbot token. Start the server once with `zolt serve`.");
  const res = await fetch(`${serverUrl()}/api${path}`, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(init.timeoutMs ?? 10_000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(String(data.error ?? `Server answered ${res.status}`));
  return data;
}

/** What tells the server which session and task a `zolt` call belongs to. */
function context() {
  return {
    session: process.env.ZOLT_SESSION ?? process.env.CLAUDE_SESSION_ID ?? undefined,
    task: process.env.ZOLT_TASK ?? undefined,
    cwd: process.cwd(),
    agent: process.env.ZOLT_AGENT ?? (process.env.CLAUDECODE ? "claude" : undefined),
  };
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function hook(agent: string): Promise<void> {
  // Zolt's own hidden runs must not show up in the feed.
  if (process.env.ZOLT_DISABLE) return;
  const raw = await readStdin();
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return;
  }
  if (input.hook_event_name === "SessionStart" && process.env.CLAUDE_ENV_FILE && input.session_id) {
    try {
      appendFileSync(
        process.env.CLAUDE_ENV_FILE,
        `export ZOLT_SESSION=${String(input.session_id)}\n`,
      );
    } catch {}
  }
  const body = {
    ...input,
    agent,
    ...(process.env.ZOLT_RUNNER ? { zolt_runner: true } : {}),
    ...(process.env.ZOLT_TASK ? { zolt_task: process.env.ZOLT_TASK } : {}),
  };
  try {
    const out = await call("/hook", { body, timeoutMs: 4000 });
    if (Object.keys(out).length) process.stdout.write(JSON.stringify(out));
  } catch {
    // Never hold up the agent because Zoltbot is off.
  }
}

export function hookCommand(): string {
  return `${join(appDir(), "bin", "zolt.mjs")} hook`;
}

type HookEntry = { matcher?: string; hooks: { type: string; command: string; timeout?: number }[] };

export function withHooks(
  settings: Record<string, unknown>,
  command: string,
): Record<string, unknown> {
  const hooks = { ...((settings.hooks as Record<string, HookEntry[]>) ?? {}) };
  for (const event of HOOK_EVENTS) {
    const list = [...(hooks[event] ?? [])].filter(
      (e) => !e.hooks?.some((h) => /zolt(\.mjs)? hook/.test(h.command)),
    );
    list.push({
      ...(event === "PostToolUse" ? { matcher: "*" } : {}),
      hooks: [{ type: "command", command, timeout: 10 }],
    });
    hooks[event] = list;
  }
  return { ...settings, hooks };
}

function connect(install: boolean): void {
  const command = hookCommand();
  const file = join(homedir(), ".claude", "settings.json");
  if (!install) {
    console.log("Add these hooks to ~/.claude/settings.json, or run `zolt connect --install`:\n");
    console.log(JSON.stringify(withHooks({}, command), null, 2));
    return;
  }
  const current = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)
    : {};
  if (existsSync(file)) copyFileSync(file, `${file}.before-zoltbot`);
  writeFileSync(file, `${JSON.stringify(withHooks(current, command), null, 2)}\n`);
  console.log(`Added Zoltbot hooks to ${file}. The old file is at ${file}.before-zoltbot.`);
  console.log("New Claude Code sessions will post to the feed.");
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      dev: { type: "boolean" },
      port: { type: "string" },
      blocked: { type: "boolean" },
      done: { type: "boolean" },
      link: { type: "string" },
      option: { type: "string", multiple: true },
      timeout: { type: "string" },
      install: { type: "boolean" },
      agent: { type: "string" },
    },
  });
  const message = positionals.join(" ").trim();

  switch (command) {
    case "serve": {
      const { serve } = await import("../server/main.js");
      await serve({
        dev: Boolean(values.dev),
        ...(values.port ? { port: Number(values.port) } : {}),
      });
      return -1;
    }
    case "hook":
      await hook(values.agent ?? "claude");
      return 0;
    case "post": {
      if (!message) throw new Error('Write the update: zolt post "what changed"');
      const kind = values.blocked ? "blocked" : values.done ? "done" : "update";
      await call("/posts", { body: { ...context(), kind, text: message, link: values.link } });
      console.log("Posted to the feed.");
      return 0;
    }
    case "ask": {
      if (!message)
        throw new Error('Write the question: zolt ask "which one?" --option A --option B');
      const post = await call("/posts", {
        body: { ...context(), kind: "question", text: message, options: values.option ?? [] },
      });
      const deadline = Date.now() + Number(values.timeout ?? 600) * 1000;
      while (Date.now() < deadline) {
        const wait = Math.min(120, Math.ceil((deadline - Date.now()) / 1000));
        const res = await call(`/posts/${String(post.id)}/wait?timeout=${wait}`, {
          timeoutMs: (wait + 10) * 1000,
        });
        if (typeof res.answer === "string") {
          console.log(res.answer);
          return 0;
        }
      }
      console.log("No answer yet. The question stays in the feed; check later with `zolt inbox`.");
      return 2;
    }
    case "inbox": {
      const ctx = context();
      const q = ctx.session ? `session=${ctx.session}` : ctx.task ? `task=${ctx.task}` : "";
      const res = await call(`/inbox?${q}`);
      const replies = (res.replies as { text: string }[]) ?? [];
      console.log(
        replies.length ? replies.map((r) => `- ${r.text}`).join("\n") : "No new replies.",
      );
      return 0;
    }
    case "connect":
      connect(Boolean(values.install));
      return 0;
    case "status":
      try {
        await call("/settings", { timeoutMs: 2000 });
        console.log(`Zoltbot is running at ${serverUrl()}`);
        return 0;
      } catch (err) {
        console.log(`Zoltbot isn’t reachable at ${serverUrl()}: ${(err as Error).message}`);
        return 1;
      }
    default:
      console.log(HELP);
      return command && command !== "help" && command !== "--help" ? 1 : 0;
  }
}
