// Turns agent hook calls into sessions, Live activity and feed posts.

import { basename } from "node:path";
import type { HookInput, HookOutput, Task } from "../types.js";
import type { Store } from "./store.js";
import { lastAssistantText } from "./transcript.js";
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

/** "last_name" or "lastName" as "Last name". */
function keyLabel(key: string): string {
  const words = key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A reply that is one JSON object, fenced or not, as "Key: value" lines. */
export function jsonLines(message: string): string | null {
  const body = message
    .trim()
    .replace(/^```[\w-]*\s*/, "")
    .replace(/\s*```$/, "")
    .trim();
  if (!body.startsWith("{")) return null;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const lines = Object.entries(value).map(
    ([k, v]) => `${keyLabel(k)}: ${short(typeof v === "string" ? v : JSON.stringify(v), 240)}`,
  );
  return lines.length ? lines.slice(0, 8).join("\n") : null;
}

/** First paragraph of a final message, short enough for a post. */
export function doneText(message: string): string {
  const json = jsonLines(message);
  if (json) return json;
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

export { lastAssistantText };

export class Hooks {
  /** Each session's last reply, for agents whose Stop event does not carry it. */
  private said = new Map<string, string>();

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
    // No prompt here: a session already under way names its task from its
    // transcript, not from whatever prompt arrives first.
    return this.zolt.newTask({ cwd: input.cwd ?? null, agent: input.agent ?? "claude" });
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

    const event = input.hook_event_name;
    // Session titles come from Claude Code transcripts; other agents name tasks from the prompt.
    if (session.agent === "claude") {
      await this.zolt.nameFromSession(
        task.id,
        session.id,
        input.transcript_path,
        event === "SessionStart" || event === "UserPromptSubmit" || event === "Stop",
      );
    }

    switch (event) {
      case "SessionStart":
        return {
          hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: AGENT_GUIDE },
        };

      case "UserPromptSubmit": {
        if (input.prompt) this.zolt.firstPrompt(task.id, input.prompt);
        this.store.recordActivity(session.id, task.id, "Thinking");
        const pending = input.hand_replies === false ? [] : this.store.pendingReplies(task.id);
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
        this.zolt.progressLater(task.id, session.id, input.transcript_path);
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

      case "AgentResponse":
        if (input.message) this.said.set(session.id, input.message);
        return null;

      case "Stop":
      case "SubagentStop": {
        if (input.hook_event_name === "SubagentStop") return null;
        const pending = input.hand_replies === false ? [] : this.store.pendingReplies(task.id);
        if (pending.length && !input.stop_hook_active) {
          this.store.markSeen(pending.map((r) => r.id));
          return { decision: "block", reason: formatReplies(pending) };
        }
        this.store.setSessionStatus(session.id, "stopped");
        if (session.byRunner) return null;
        const message =
          input.last_assistant_message ??
          this.said.get(session.id) ??
          (await lastAssistantText(input.transcript_path));
        this.said.delete(session.id);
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
        this.said.delete(session.id);
        this.store.setSessionStatus(session.id, "stopped");
        return null;

      default:
        return null;
    }
  }
}
