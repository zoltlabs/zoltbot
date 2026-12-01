// Where each agent keeps its hooks, and how Zoltbot adds its own without touching yours.
// Used by `zolt connect` and by the Connect page's status.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { HookAgent } from "./server/agents.js";

type Json = Record<string, unknown>;
type Command = { type?: string; command: string; timeout?: number };
type Entry = { matcher?: string; hooks?: Command[]; command?: string };

/** Matches a hook command Zoltbot added, so a second install replaces it. */
const OURS = /zolt(\.mjs)?'? hook/;

const isOurs = (e: Entry) =>
  OURS.test(e.command ?? "") || Boolean(e.hooks?.some((h) => OURS.test(h.command)));

/** Claude Code's events. Codex reads the same file format. */
export const CLAUDE_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PostToolUse",
  "Notification",
  "Stop",
  "SessionEnd",
] as const;

export const CODEX_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PostToolUse",
  "PermissionRequest",
  "Stop",
  "SessionEnd",
] as const;

export const CURSOR_EVENTS = [
  "sessionStart",
  "beforeSubmitPrompt",
  "postToolUse",
  "afterAgentResponse",
  "stop",
  "sessionEnd",
] as const;

export const GROK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PostToolUse",
  "Notification",
  "Stop",
  "SessionEnd",
] as const;

export const ANTIGRAVITY_EVENTS = ["SessionStart", "PreInvocation", "PostToolUse", "Stop"] as const;

/** Antigravity groups hooks under a name; this is Zoltbot's group. */
export const ANTIGRAVITY_GROUP = "zoltbot";

/**
 * Claude Code and Codex: `{ hooks: { Event: [{ matcher?, hooks: [command] }] } }`.
 * Keeps your hooks and replaces any Zoltbot hook from an earlier install.
 */
export function withHooks(
  settings: Json,
  command: string,
  events: readonly string[] = CLAUDE_EVENTS,
): Json {
  const hooks = { ...((settings.hooks as Record<string, Entry[]>) ?? {}) };
  for (const event of events) {
    const list = (hooks[event] ?? []).filter((e) => !isOurs(e));
    list.push({
      ...(event === "PostToolUse" ? { matcher: "*" } : {}),
      hooks: [{ type: "command", command, timeout: 10 }],
    });
    hooks[event] = list;
  }
  return { ...settings, hooks };
}

/** Cursor: `{ version: 1, hooks: { event: [{ command, timeout }] } }`. */
export function withCursorHooks(settings: Json, command: string): Json {
  const hooks = { ...((settings.hooks as Record<string, Entry[]>) ?? {}) };
  for (const event of CURSOR_EVENTS) {
    const list = (hooks[event] ?? []).filter((e) => !isOurs(e));
    list.push({ command, timeout: 10 } as Entry);
    hooks[event] = list;
  }
  return { version: 1, ...settings, hooks };
}

/**
 * Antigravity: `{ group: { Event: [...] } }`. Tool events take `{ matcher, hooks }`,
 * the others a bare command. Zoltbot owns only its own group.
 */
export function withAntigravityHooks(settings: Json, command: string): Json {
  const group: Record<string, unknown> = { enabled: true };
  for (const event of ANTIGRAVITY_EVENTS) {
    const hook = { type: "command", command: `${command} --event ${event}`, timeout: 10 };
    group[event] = event === "PostToolUse" ? [{ matcher: "*", hooks: [hook] }] : [hook];
  }
  return { ...settings, [ANTIGRAVITY_GROUP]: group };
}

export interface AgentSetup {
  agent: HookAgent;
  /** The file the hooks go in, from the home folder. */
  file: string;
  merge: (current: Json, command: string) => Json;
}

export const SETUPS: Record<HookAgent, AgentSetup> = {
  claude: { agent: "claude", file: ".claude/settings.json", merge: (c, cmd) => withHooks(c, cmd) },
  codex: {
    agent: "codex",
    file: ".codex/hooks.json",
    merge: (c, cmd) => withHooks(c, cmd, CODEX_EVENTS),
  },
  cursor: { agent: "cursor", file: ".cursor/hooks.json", merge: withCursorHooks },
  // Grok Build reads every file in ~/.grok/hooks, so Zoltbot keeps its own.
  grok: {
    agent: "grok",
    file: ".grok/hooks/zoltbot.json",
    merge: (c, cmd) => withHooks(c, cmd, GROK_EVENTS),
  },
  antigravity: {
    agent: "antigravity",
    file: ".gemini/config/hooks.json",
    merge: withAntigravityHooks,
  },
};

/** The hook command for one agent. Quoted when the path has spaces. */
export function agentCommand(zoltBin: string, agent: HookAgent): string {
  const bin = /\s/.test(zoltBin) ? `'${zoltBin}'` : zoltBin;
  return agent === "claude" ? `${bin} hook` : `${bin} hook --agent ${agent}`;
}

function readJson(file: string): Json {
  if (!existsSync(file)) return {};
  const raw = readFileSync(file, "utf8").replace(/^﻿/, "");
  return raw.trim() ? (JSON.parse(raw) as Json) : {};
}

/** True when the agent's hook file already calls `zolt hook`. */
export function isInstalled(agent: HookAgent, home = homedir()): boolean {
  try {
    return OURS.test(readFileSync(join(home, SETUPS[agent].file), "utf8"));
  } catch {
    return false;
  }
}

/** Adds Zoltbot's hooks for one agent. Copies the old file next to it first. */
export function install(
  agent: HookAgent,
  zoltBin: string,
  home = homedir(),
): { file: string; backup: string | null } {
  const setup = SETUPS[agent];
  const file = join(home, setup.file);
  const current = readJson(file);
  let backup: string | null = null;
  if (existsSync(file)) {
    // The first copy is the file as it was before Zoltbot touched it; keep that one.
    backup = `${file}.before-zoltbot`;
    if (!existsSync(backup)) copyFileSync(file, backup);
  } else {
    mkdirSync(dirname(file), { recursive: true });
  }
  const next = setup.merge(current, agentCommand(zoltBin, agent));
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return { file, backup };
}
