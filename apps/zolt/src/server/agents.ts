// Translates each coding agent's own hook payloads into the Claude Code shape that
// `Hooks.handle` reads, and Zoltbot's answer back into what that agent expects.
// docs/agents.md describes each tool's hooks and how they map.

import type { AgentKind, HookInput, HookOutput } from "../types.js";

/** Agents with hooks that `zolt connect --install --agent <name>` can add. */
export const HOOK_AGENTS = ["claude", "codex", "cursor", "grok", "antigravity"] as const;
export type HookAgent = (typeof HOOK_AGENTS)[number];

type Raw = Record<string, unknown>;

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v : undefined;
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function firstRoot(v: unknown): string | undefined {
  return Array.isArray(v) ? str(v[0]) : undefined;
}

/** The event name, whichever key the agent used. */
export function eventName(raw: Raw): string {
  return str(raw.hook_event_name) ?? str(raw.hookEventName) ?? "";
}

/** Zoltbot's own fields that `zolt hook` adds to every payload. */
function zoltFields(raw: Raw, agent: AgentKind): Partial<HookInput> {
  return {
    agent,
    ...(raw.zolt_runner ? { zolt_runner: true } : {}),
    ...(str(raw.zolt_task) ? { zolt_task: str(raw.zolt_task) } : {}),
  };
}

/** The file a patch touches, from Codex's `apply_patch` input. */
function patchFile(patch: unknown): string | undefined {
  const m =
    typeof patch === "string" ? /\*\*\* (?:Update|Add|Delete) File: (.+)/.exec(patch) : null;
  return m?.[1]?.trim();
}

// Tool names each agent uses, as the Claude Code names `describeTool` knows.
const CODEX_TOOLS: Record<string, string> = { shell: "Bash", exec_command: "Bash" };

const CURSOR_TOOLS: Record<string, string> = {
  Shell: "Bash",
  Read: "Read",
  Write: "Write",
  Edit: "Edit",
  StrReplace: "Edit",
  Delete: "Edit",
  Grep: "Grep",
  Glob: "Glob",
  WebSearch: "WebSearch",
  WebFetch: "WebFetch",
  Task: "Task",
  TodoWrite: "TodoWrite",
};

const ANTIGRAVITY_TOOLS: Record<string, string> = {
  run_command: "Bash",
  read_file: "Read",
  view_file: "Read",
  write_to_file: "Write",
  replace_file_content: "Edit",
  multi_replace_file_content: "Edit",
  edit_file: "Edit",
  grep_search: "Grep",
  find_by_name: "Glob",
  list_dir: "Glob",
  search_web: "WebSearch",
  read_url_content: "WebFetch",
};

/** Tool input with the keys `describeTool` reads: file_path, command, pattern, query, url. */
function toolInput(input: Record<string, unknown>): Record<string, unknown> {
  const file =
    str(input.file_path) ??
    str(input.path) ??
    str(input.target_file) ??
    str(input.Path) ??
    str(input.AbsolutePath) ??
    str(input.TargetFile) ??
    patchFile(input.command) ??
    patchFile(input.patch);
  const command = str(input.command) ?? str(input.CommandLine);
  const pattern = str(input.pattern) ?? str(input.Query) ?? str(input.Pattern);
  const url = str(input.url) ?? str(input.Url);
  const query = str(input.query) ?? str(input.search_query) ?? str(input.Query);
  return {
    ...input,
    ...(file ? { file_path: file } : {}),
    ...(command ? { command } : {}),
    ...(pattern ? { pattern } : {}),
    ...(url ? { url } : {}),
    ...(query ? { query } : {}),
  };
}

function codexInput(raw: Raw): HookInput | null {
  const event = eventName(raw);
  const base = { ...(raw as unknown as HookInput), ...zoltFields(raw, "codex") };
  switch (event) {
    case "SessionStart":
    case "UserPromptSubmit":
    case "Stop":
    case "SessionEnd":
      return base;
    case "PreToolUse":
    case "PostToolUse": {
      const name = str(raw.tool_name);
      const input = toolInput(obj(raw.tool_input));
      const tool = name === "apply_patch" ? "Edit" : name ? (CODEX_TOOLS[name] ?? name) : name;
      return { ...base, ...(tool ? { tool_name: tool } : {}), tool_input: input };
    }
    case "PermissionRequest":
      return {
        ...base,
        hook_event_name: "Notification",
        message: `Codex needs your permission to use ${str(raw.tool_name) ?? "a tool"}`,
      };
    default:
      return null;
  }
}

function cursorInput(raw: Raw): HookInput | null {
  const id = str(raw.conversation_id) ?? str(raw.session_id);
  if (!id) return null;
  const cwd = str(raw.cwd) ?? firstRoot(raw.workspace_roots);
  const base: HookInput = {
    hook_event_name: "",
    session_id: id,
    ...(cwd ? { cwd } : {}),
    ...(str(raw.transcript_path) ? { transcript_path: str(raw.transcript_path) } : {}),
    ...zoltFields(raw, "cursor"),
  };
  switch (eventName(raw)) {
    case "sessionStart":
      return { ...base, hook_event_name: "SessionStart" };
    case "beforeSubmitPrompt":
      return { ...base, hook_event_name: "UserPromptSubmit", prompt: str(raw.prompt) ?? "" };
    case "postToolUse": {
      const name = str(raw.tool_name) ?? "";
      const tool = name.startsWith("MCP:") ? name.slice(4) : (CURSOR_TOOLS[name] ?? name);
      return {
        ...base,
        hook_event_name: "PostToolUse",
        tool_name: tool,
        tool_input: toolInput(obj(raw.tool_input)),
      };
    }
    case "afterShellExecution":
      return {
        ...base,
        hook_event_name: "PostToolUse",
        tool_name: "Bash",
        tool_input: { command: str(raw.command) ?? "" },
      };
    case "afterFileEdit":
      return {
        ...base,
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_input: { file_path: str(raw.file_path) ?? "" },
      };
    case "afterAgentResponse":
      return { ...base, hook_event_name: "AgentResponse", message: str(raw.text) ?? "" };
    case "stop":
      // Only a finished turn is Done; aborted and errored turns just stop.
      if (raw.status && raw.status !== "completed") {
        return { ...base, hook_event_name: "SessionEnd" };
      }
      return { ...base, hook_event_name: "Stop", stop_hook_active: Number(raw.loop_count) > 0 };
    case "sessionEnd":
      return { ...base, hook_event_name: "SessionEnd" };
    default:
      return null;
  }
}

const GROK_EVENTS = new Set([
  "SessionStart",
  "UserPromptSubmit",
  "PostToolUse",
  "Notification",
  "Stop",
  "SessionEnd",
]);

/**
 * Grok Build uses Claude Code's event names. Its docs show camelCase fields, so this
 * reads both spellings. Its docs don't say it reads additionalContext or lets a Stop
 * hook keep the turn going, so your replies wait for `zolt inbox` instead.
 */
function grokInput(raw: Raw): HookInput | null {
  const event = eventName(raw);
  const id = str(raw.session_id) ?? str(raw.sessionId);
  if (!id || !GROK_EVENTS.has(event)) return null;
  const cwd = str(raw.cwd) ?? str(raw.workspaceRoot);
  const transcript = str(raw.transcript_path) ?? str(raw.transcriptPath);
  const tool = str(raw.tool_name) ?? str(raw.toolName);
  const message = str(raw.last_assistant_message) ?? str(raw.lastAssistantMessage);
  return {
    hook_event_name: event,
    session_id: id,
    ...(cwd ? { cwd } : {}),
    ...(transcript ? { transcript_path: transcript } : {}),
    ...(str(raw.prompt) ? { prompt: str(raw.prompt) } : {}),
    ...(str(raw.message) ? { message: str(raw.message) } : {}),
    ...(message ? { last_assistant_message: message } : {}),
    ...(tool
      ? {
          tool_name: CURSOR_TOOLS[tool] ?? tool,
          tool_input: toolInput(obj(raw.tool_input ?? raw.toolInput)),
        }
      : {}),
    hand_replies: false,
    ...zoltFields(raw, "grok"),
  };
}

function antigravityInput(raw: Raw): HookInput | null {
  const id = str(raw.conversationId) ?? str(raw.session_id);
  if (!id) return null;
  const cwd = str(raw.cwd) ?? firstRoot(raw.workspacePaths);
  const base: HookInput = {
    hook_event_name: "",
    session_id: id,
    ...(cwd ? { cwd } : {}),
    ...(str(raw.transcriptPath) ? { transcript_path: str(raw.transcriptPath) } : {}),
    ...zoltFields(raw, "antigravity"),
  };
  switch (eventName(raw)) {
    case "SessionStart":
      return { ...base, hook_event_name: "SessionStart" };
    case "PreInvocation":
      // The first model call of a turn carries the prompt you sent.
      if (Number(raw.invocationNum ?? 0) !== 0) return null;
      return { ...base, hook_event_name: "UserPromptSubmit", prompt: str(raw.lastUserInput) ?? "" };
    case "PostToolUse": {
      const call = obj(raw.toolCall);
      const name = str(call.name) ?? "";
      return {
        ...base,
        hook_event_name: "PostToolUse",
        tool_name: ANTIGRAVITY_TOOLS[name] ?? name,
        tool_input: toolInput(obj(call.args)),
      };
    }
    case "Stop":
      if (raw.fullyIdle === false) return null;
      return {
        ...base,
        hook_event_name: "Stop",
        stop_hook_active: Boolean(raw.continuationActive ?? raw.continuation_active),
      };
    default:
      return null;
  }
}

/** The payload as Zoltbot's `HookInput`, or null when the event means nothing to it. */
export function toHookInput(agent: AgentKind, raw: Raw): HookInput | null {
  switch (agent) {
    case "codex":
      return codexInput(raw);
    case "cursor":
      return cursorInput(raw);
    case "grok":
      return grokInput(raw);
    case "antigravity":
      return antigravityInput(raw);
    default:
      return { ...(raw as unknown as HookInput), agent };
  }
}

/**
 * What `zolt hook` prints back to the agent. Claude Code and Codex read the same
 * shape; Cursor and Antigravity have their own.
 */
export function toAgentOutput(agent: AgentKind, raw: Raw, out: HookOutput | null): unknown {
  const event = eventName(raw);
  const context = out?.hookSpecificOutput?.additionalContext;
  switch (agent) {
    case "cursor":
      if (event === "beforeSubmitPrompt") return { continue: true };
      if (event === "sessionStart" && context) return { additional_context: context };
      if (event === "stop" && out?.decision === "block") return { followup_message: out.reason };
      return {};
    case "antigravity":
      if (event === "Stop" && out?.decision === "block") {
        return { decision: "continue", reason: out.reason };
      }
      if (context) return { injectSteps: [{ systemMessage: context }] };
      return {};
    case "grok":
      return {};
    default:
      return out ?? {};
  }
}

/** What to print when the server is off, for agents that need an answer. */
export function offlineOutput(agent: string, raw: Raw): string {
  if (agent === "cursor" && eventName(raw) === "beforeSubmitPrompt") return '{"continue":true}';
  return "";
}
