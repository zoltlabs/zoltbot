// Turns agent hook calls into sessions, Live activity and feed posts.

import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import type { HookInput, HookOutput, Task } from "../types.js";
import type { Store } from "./store.js";
import type { Zolt } from "./zolt.js";

export const AGENT_GUIDE = [
  "This session posts to the Zoltbot feed, where its owner follows agent work.",
  'When you finish something worth seeing, or reach a milestone, run `zolt post "what changed and where"`.',
  'If you need a decision, run `zolt ask "question" --option "A" --option "B"`; it waits for the answer.',
  'If you are stuck on something only the owner can fix, run `zolt post --blocked "what you need"`.',
  "Replies from the feed arrive as messages in this session. Keep posts short and concrete.",
].join("\n");

function short(text: string, max: number): string {
  const t = text.trim().replace(/\s+/g, " ");
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** A one-line description of a tool call for the Live view. */
export function describeTool(
  name: string | undefined,
  input: Record<string, unknown> = {},
): string {
  const file = typeof input.file_path === "string" ? basename(input.file_path) : null;
  switch (name) {
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return `Editing ${file ?? "a file"}`;
    case "Read":
      return `Reading ${file ?? "a file"}`;
    case "Bash":
      return `$ ${short(String(input.command ?? ""), 90)}`;
    case "Grep":
    case "Glob":
      return `Searching for ${short(String(input.pattern ?? ""), 60)}`;
    case "WebSearch":
      return `Searching the web for ${short(String(input.query ?? ""), 60)}`;
    case "WebFetch":
      try {
        return `Reading ${new URL(String(input.url)).host}`;
      } catch {
        return "Reading a web page";
      }
    case "Task":
    case "Agent":
      return `Started a subagent: ${short(String(input.description ?? ""), 60)}`;
    case "TodoWrite":
      return "Updating its plan";
    default:
      return name ? short(name.replace(/^mcp__[^_]+__/, ""), 60) : "Working";
  }
}

/** The last thing the assistant said, from the session transcript. */
export async function lastAssistantText(path: string | undefined): Promise<string | null> {
  if (!path) return null;
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return null;
  }
  const lines = raw.trimEnd().split("\n");
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 400; i--) {
    try {
      const entry = JSON.parse(lines[i] ?? "") as {
        type?: string;
        message?: { content?: unknown };
      };
      if (entry.type !== "assistant") continue;
      const content = entry.message?.content;
      if (typeof content === "string" && content.trim()) return content;
      if (Array.isArray(content)) {
        const text = content
          .filter((c): c is { type: string; text: string } => c?.type === "text")
          .map((c) => c.text)
          .join("\n")
          .trim();
        if (text) return text;
      }
    } catch {}
  }
  return null;
}

/** First paragraph of a final message, short enough for a post. */
export function doneText(message: string): string {
  const para = message
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .find((p) => p && !p.startsWith("```"));
  return short((para ?? message).replace(/^#+\s*/, ""), 480);
}

export function formatReplies(replies: { text: string }[]): string {
  const body = replies.map((r) => `- ${r.text}`).join("\n");
  return `New replies from the owner on the Zoltbot feed:\n${body}\nRead them and act on them before you stop.`;
}

export class Hooks {
  constructor(
    private store: Store,
    private zolt: Zolt,
  ) {}

  private async taskFor(input: HookInput): Promise<Task> {
    const known = this.store.session(input.session_id);
    if (known) {
      const t = this.store.task(known.taskId);
      if (t) return t;
    }
    if (input.zolt_task) {
      const t = this.store.task(input.zolt_task);
      if (t) return t;
    }
    return this.zolt.newTask({
      cwd: input.cwd ?? null,
      agent: input.agent ?? "claude",
      prompt: input.prompt ?? null,
    });
  }

  async handle(input: HookInput): Promise<HookOutput | null> {
    if (!input.session_id) return null;
    const task = await this.taskFor(input);
    const session = this.store.upsertSession({
      id: input.session_id,
      taskId: task.id,
      agent: input.agent ?? "claude",
      cwd: input.cwd ?? null,
      byRunner: Boolean(input.zolt_runner),
      status: "running",
    });

    switch (input.hook_event_name) {
      case "SessionStart":
        return {
          hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: AGENT_GUIDE },
        };

      case "UserPromptSubmit": {
        if (input.prompt) this.zolt.firstPrompt(task.id, input.prompt);
        this.store.recordActivity(session.id, task.id, "Thinking");
        const pending = this.store.pendingReplies(task.id);
        if (!pending.length) return null;
        this.store.markSeen(pending.map((r) => r.id));
        return {
          hookSpecificOutput: {
            hookEventName: "UserPromptSubmit",
            additionalContext: formatReplies(pending),
          },
        };
      }

      case "PostToolUse":
      case "PreToolUse":
        this.store.recordActivity(
          session.id,
          task.id,
          describeTool(input.tool_name, input.tool_input),
        );
        return null;

      case "Notification": {
        // Permission prompts can only be answered in the agent, so they post as Blocked.
        const message = input.message ?? "";
        if (!/permission|approve|allow/i.test(message)) return null;
        const open = this.store.feed({}).needs.find((p) => p.taskId === task.id);
        if (open?.kind === "blocked" && open.text === message) return null;
        this.store.addPost({
          taskId: task.id,
          sessionId: session.id,
          agent: session.agent,
          kind: "blocked",
          text: message,
        });
        return null;
      }

      case "Stop":
      case "SubagentStop": {
        if (input.hook_event_name === "SubagentStop") return null;
        const pending = this.store.pendingReplies(task.id);
        if (pending.length && !input.stop_hook_active) {
          this.store.markSeen(pending.map((r) => r.id));
          return { decision: "block", reason: formatReplies(pending) };
        }
        this.store.setSessionStatus(session.id, "stopped");
        if (session.byRunner) return null;
        const message =
          input.last_assistant_message ?? (await lastAssistantText(input.transcript_path));
        if (message) {
          this.store.addOrRefreshDone({
            taskId: task.id,
            sessionId: session.id,
            agent: session.agent,
            kind: "done",
            text: doneText(message),
          });
        }
        this.store.setDone(task.id, true);
        return null;
      }

      case "SessionEnd":
        this.store.setSessionStatus(session.id, "stopped");
        return null;

      default:
        return null;
    }
  }
}
