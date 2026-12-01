// `zolt`: run the server, post from an agent, and relay Claude Code hooks.

import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { appDir, readToken, serverUrl } from "../config.js";
import { agentCommand, install, isInstalled, SETUPS } from "../connect.js";
import { eventName, HOOK_AGENTS, type HookAgent, offlineOutput } from "../server/agents.js";

const HELP = `Usage: zolt <command>

  serve [--dev] [--port N]     Run the Zoltbot server and web app
  post <text>                  Post an update to the feed
       --blocked | --done      Post as blocked or done instead
       --link <url>            Attach a link
  ask <question> --option A --option B [--timeout 600]
                               Post a question and print the answer
  inbox                        Print new replies for this session
  connect [--install] [--agent claude|codex|cursor|grok|antigravity]
                               Show, or add, an agent's hooks (Claude Code by default)
  status                       Check that the server is running
  hook [--agent claude] [--event Name]
                               Relay a hook event (the agent runs this)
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

async function hook(agent: string, event: string | undefined): Promise<void> {
  // Zolt's own hidden runs must not show up in the feed.
  if (process.env.ZOLT_DISABLE) return;
  const raw = await readStdin();
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return;
  }
  if (event && !eventName(input)) input.hook_event_name = event;
  // Grok Build also runs Claude Code's and Cursor's hooks. With its own Zoltbot hook
  // installed, those copies stay quiet so each event posts once, tagged Grok.
  if (agent !== "grok" && process.env.GROK_SESSION_ID && isInstalled("grok")) {
    process.stdout.write(offlineOutput(agent, input));
    return;
  }
  if (
    agent === "claude" &&
    input.hook_event_name === "SessionStart" &&
    process.env.CLAUDE_ENV_FILE &&
    input.session_id
  ) {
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
    else process.stdout.write(offlineOutput(agent, input));
  } catch {
    // Never hold up the agent because Zoltbot is off.
    process.stdout.write(offlineOutput(agent, input));
  }
}

const NAMES: Record<HookAgent, string> = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  grok: "Grok Build",
  antigravity: "Antigravity",
};

const AFTER: Record<HookAgent, string> = {
  claude: "New Claude Code sessions will post to the feed.",
  codex:
    "New Codex sessions will post to the feed. Codex asks you to review new hooks once; open /hooks in Codex if it doesn’t.",
  cursor: "New Cursor agent chats and cursor-agent runs will post to the feed.",
  grok: "New Grok Build sessions will post to the feed. Read replies from the feed with `zolt inbox`.",
  antigravity: "New Antigravity conversations will post to the feed.",
};

function zoltBin(): string {
  return join(appDir(), "bin", "zolt.mjs");
}

function connect(doInstall: boolean, name: string): void {
  if (!HOOK_AGENTS.includes(name as HookAgent)) {
    throw new Error(
      `Zoltbot can add hooks for ${HOOK_AGENTS.join(", ")}. For other agents, see apps/zolt/docs/agents.md.`,
    );
  }
  const agent = name as HookAgent;
  const setup = SETUPS[agent];
  if (!doInstall) {
    console.log(
      `Add these hooks to ~/${setup.file}, or run \`zolt connect --install --agent ${agent}\`:\n`,
    );
    console.log(JSON.stringify(setup.merge({}, agentCommand(zoltBin(), agent)), null, 2));
    return;
  }
  const { file, backup } = install(agent, zoltBin());
  console.log(
    `Added Zoltbot hooks for ${NAMES[agent]} to ${file}.${backup ? ` The old file is at ${backup}.` : ""}`,
  );
  console.log(AFTER[agent]);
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
      event: { type: "string" },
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
      await hook(values.agent ?? "claude", values.event);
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
      const q = ctx.session
        ? `session=${ctx.session}`
        : ctx.task
          ? `task=${ctx.task}`
          : `cwd=${encodeURIComponent(ctx.cwd)}`;
      const res = await call(`/inbox?${q}`);
      const replies = (res.replies as { text: string }[]) ?? [];
      console.log(
        replies.length ? replies.map((r) => `- ${r.text}`).join("\n") : "No new replies.",
      );
      return 0;
    }
    case "connect":
      connect(Boolean(values.install), values.agent ?? "claude");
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
