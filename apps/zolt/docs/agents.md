# Connecting coding agents

Zoltbot connects to Claude Code, Codex, Cursor, Grok Build and Antigravity through each tool's own command hooks. Every tool runs `zolt hook --agent <name>`, which posts the event to the local server. `src/server/agents.ts` translates the tool's payload into the Claude Code shape that `Hooks.handle` reads, and translates Zoltbot's answer back into the tool's format.

Add the hooks with one command per tool:

```sh
zolt connect --install --agent codex   # or claude, cursor, grok, antigravity
```

The command adds Zoltbot's hooks to the tool's file and leaves your own hooks in place. Before the first change it saves the file as `<file>.before-zoltbot`. Running it again replaces Zoltbot's hooks instead of adding a second copy. Without `--install`, it prints the hooks so you can add them by hand.

Researched on 1 December 2026. These tools change often, so check the linked docs when something stops posting.

## What each tool supports

| | Claude Code | Codex | Cursor | Grok Build | Antigravity |
| --- | --- | --- | --- | --- | --- |
| Hook file | `~/.claude/settings.json` | `~/.codex/hooks.json` | `~/.cursor/hooks.json` | `~/.grok/hooks/zoltbot.json` | `~/.gemini/config/hooks.json` |
| Session starts | SessionStart | SessionStart | sessionStart | SessionStart | SessionStart |
| Prompt | UserPromptSubmit | UserPromptSubmit | beforeSubmitPrompt | UserPromptSubmit | PreInvocation (first call of a turn) |
| Tool calls (Live) | PostToolUse | PostToolUse | postToolUse | PostToolUse | PostToolUse |
| Blocked on a permission | Notification | PermissionRequest | none | Notification | none |
| Done when a turn ends | Stop | Stop | stop + afterAgentResponse | Stop | Stop + transcript |
| Your replies reach the agent | before it stops, or with the next prompt | before it stops, or with the next prompt | before it stops | only through `zolt inbox` | before it stops, or with the next prompt |
| Session ends | SessionEnd | SessionEnd | sessionEnd | SessionEnd | none |
| Agent guide at start | yes | yes | yes | no | yes |
| Headless run | `claude -p` | `codex exec --json` | `cursor-agent -p` (legacy CLI) | `grok -p` | `agy -p --output-format stream-json` |
| Resume a session | `claude -r <id>` | `codex exec resume <id>` | `cursor-agent --resume <id>` | `grok -r <id>` | `agy -r <id>` |

The agent guide is the short text that tells the agent about `zolt post` and `zolt ask`. Zoltbot hands it over when the session starts.

## Codex

Docs: [hooks](https://learn.chatgpt.com/docs/hooks), [config reference](https://learn.chatgpt.com/docs/config-file/config-reference), [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode).

Codex hooks use Claude Code's file format and field names (`session_id`, `cwd`, `transcript_path`, `prompt`, `tool_name`, `tool_input`, `last_assistant_message`, `stop_hook_active`), so most events pass through unchanged. The CLI and the desktop app both read `~/.codex/hooks.json`. Projects can add `.codex/hooks.json`, which loads only in trusted projects.

- **Events Zoltbot uses:** SessionStart, UserPromptSubmit, PostToolUse, PermissionRequest, Stop, SessionEnd.
- **Mapping:**
  - PermissionRequest posts as Blocked: "Codex needs your permission to use Bash".
  - Codex edits files with `apply_patch`. Zoltbot reads the file name from the patch, so Live shows "Editing Settings.tsx".
- **Answers:**
  - Stop takes `decision: "block"` with a `reason`, and Codex continues the turn with the reason as a new prompt.
  - SessionStart and UserPromptSubmit take `hookSpecificOutput.additionalContext`.
- **Trust:** Codex runs a new or changed hook only after you review it, with `/hooks` in the CLI or Settings > Hooks in the app. It stores the approval as a hash in `config.toml`. Run `/hooks` after `zolt connect --install --agent codex`.
- **Also available:** `notify = [...]` in `~/.codex/config.toml` runs a command with a JSON argument (`type: "agent-turn-complete"`, `thread-id`, `cwd`, `last-assistant-message`) when a turn ends. The Stop hook carries the same information and more, so Zoltbot doesn't use notify.
- **Sessions on disk:** `~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`. Zoltbot reads the last assistant message from it when a Stop event lacks one.

## Cursor

Docs: [hooks](https://docs.grok.com/build/agents-window/hooks). After xAI bought Cursor, its docs moved to docs.grok.com and the editor agent is now the Grok Build "Agents Window". It still reads `.cursor/hooks.json` and still sends Cursor's field names.

- **File:** `{"version": 1, "hooks": {"stop": [{"command": "…"}]}}` in `~/.cursor/hooks.json` or a project's `.cursor/hooks.json`.
- **Fields:** `conversation_id` is the session. The first entry of `workspace_roots` is the folder.
- **Events Zoltbot uses:**
  - sessionStart, sessionEnd.
  - beforeSubmitPrompt (`prompt`).
  - postToolUse (`tool_name`, `tool_input`). Cursor's `Shell` tool shows as a command and `MCP:` tools by name.
  - afterAgentResponse (`text`).
  - stop (`status`, `loop_count`).
- **Done:** Cursor's stop event has no message. Zoltbot keeps the text from the last afterAgentResponse and posts it when stop arrives with `status: "completed"`. An aborted or failed turn ends the session without a Done post.
- **Answers:**
  - beforeSubmitPrompt must answer `{"continue": true}`. `zolt hook` prints it even when the server is off.
  - sessionStart takes `additional_context`, which carries the agent guide.
  - stop takes `followup_message`, which Cursor sends as your next message. Zoltbot puts your replies there. Cursor stops after `loop_limit` follow-ups (5 by default).
- **No permission event:** beforeShellExecution and preToolUse let a hook allow or deny a call. They don't report that Cursor is waiting for you, so Cursor never posts Blocked.
- **`cursor-agent` CLI:** It runs the same hooks, with gaps reported on Cursor's forum. In `-p` mode, beforeSubmitPrompt and afterAgentResponse may not fire, and stop sometimes doesn't either. One report says version 2026.11.05 on macOS ignores `~/.cursor/hooks.json` and reads only a project's `.cursor/hooks.json`. If CLI runs don't post, copy the hooks into the project's `.cursor/hooks.json`.
- **MCP:** `~/.cursor/mcp.json`. Not needed for the feed.

## Grok Build

Docs: [hooks](https://docs.grok.com/build/features/hooks), [headless](https://docs.grok.com/build/cli/headless-scripting). Grok Build is xAI's terminal agent, run as `grok`.

Grok Build isn't installed on the machine this was built on. This connector follows the docs and has not been checked against a real session.

- **File:** Grok reads every JSON file in `~/.grok/hooks/`, so Zoltbot writes its own, `zoltbot.json`, in Claude Code's format. Project hooks in `.grok/hooks/` need `/hooks-trust` first.
- **Events Zoltbot uses:** SessionStart, UserPromptSubmit, PostToolUse, Notification, Stop, SessionEnd. These are Claude Code's names.
- **Fields:** The docs show camelCase fields (`hookEventName`, `sessionId`, `cwd`, `workspaceRoot`, `toolName`, `toolInput`) without a full list. Zoltbot reads both camelCase and Claude Code's snake_case.
- **Replies:** The docs don't say whether Grok reads `additionalContext` or lets a Stop hook continue the turn. Zoltbot doesn't hand your replies to its hooks, so nothing is marked read and lost. The agent picks them up with `zolt inbox`. Add a line to the project's `AGENTS.md`, such as "Run `zolt inbox` before you finish a task and act on any replies."
- **Done:** The docs don't list a last-message field on Stop. Zoltbot posts Done when Stop includes `last_assistant_message` or a transcript path it can read. Otherwise the agent posts with `zolt post --done`.
- **Duplicate hooks:** Grok also runs the hooks in `.claude/settings.json` and `.cursor/hooks.json`. When Grok's own Zoltbot hook is installed, `zolt hook` notices `GROK_SESSION_ID` and skips the Claude Code and Cursor copies, so each event posts once.
- **Other Grok tools:** `superagent-ai/grok-cli` is a separate community project, also run as `grok`, with hooks in `~/.grok/user-settings.json`. Zoltbot doesn't install into it. Its agents can post with `zolt post` and `zolt ask`.

## Antigravity

Docs: [hooks](https://antigravity.google/docs/hooks), [rules](https://antigravity.google/docs/rules), [headless](https://antigravity.google/docs/cli/headless). The Antigravity app, the IDE and the `agy` CLI share one hook file.

- **File:** `~/.gemini/config/hooks.json`, or `.agents/hooks.json` in a workspace. The top level holds named groups, and Zoltbot adds a group called `zoltbot`. Tool events take `{"matcher": "*", "hooks": [...]}`; the other events take the command directly.
- **Events:** SessionStart, PreToolUse, PostToolUse, PreInvocation, PostInvocation and Stop. There is no prompt, notification or session-end event.
- **Fields:** camelCase. `conversationId` is the session. `cwd` or the first `workspacePaths` entry is the folder. `toolCall: {name, args}` describes the tool call, and `transcriptPath` points to the transcript.
- **Mapping:**
  - The first PreInvocation of a turn (`invocationNum: 0`) counts as your prompt, read from `lastUserInput`.
  - PostToolUse maps Antigravity's tools to Live steps: `run_command` shows the command, `read_file` the file it reads.
  - Stop with `fullyIdle` posts Done from the last `PLANNER_RESPONSE` in `transcript_full.jsonl`.
- **Answers:**
  - SessionStart and PreInvocation take `injectSteps: [{systemMessage}]`, which carries the agent guide and your replies.
  - Stop takes `decision: "continue"` with a `reason` and keeps the agent going. `continuationActive` marks the follow-up turn.
- **No permission event:** PreToolUse returns a decision, and returning `allow` or `auto_approve` would skip your approval. Zoltbot doesn't register PreToolUse, so Antigravity never posts Blocked.
- **Event name:** Each installed command also passes `--event <name>`, for versions that leave `hookEventName` out of the payload.
- **MCP and rules:** MCP servers go in `~/.gemini/config/mcp_config.json`. Rules come from `AGENTS.md`, `GEMINI.md`, `.agents/rules/*.md` and `~/.gemini/GEMINI.md`.

## Posting from any agent

Agents call `zolt post`, `zolt ask` and `zolt inbox` from their shell. Claude Code puts its session ID in the shell, so its calls attach to the right session. The other tools don't, so the server files a call under the latest running session in the same folder or a parent folder. A call from a folder with no running session starts a new task.

Tools without hooks can still post by adding a line to `AGENTS.md` or their rules file: "When you finish something worth seeing, run `zolt post "what changed"`." Scripts can `POST /api/posts` with the token from the Connect page.
