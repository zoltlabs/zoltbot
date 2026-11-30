// Starts Claude Code for tasks begun from the feed, and opens them in the Claude app.
// Zoltbot keeps no chat state: Claude Code owns the session, we only keep its id.

import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Session } from "../types.js";
import { describeTool, doneText } from "./hooks.js";
import type { Store } from "./store.js";
import { taskName, type Zolt } from "./zolt.js";

export interface RunnerOptions {
  claudeBin?: string;
  /** Env every run gets so its hooks and `zolt` calls reach this server. */
  env?: Record<string, string>;
  spawnImpl?: typeof spawn;
}

interface StreamLine {
  type?: string;
  subtype?: string;
  session_id?: string;
  is_error?: boolean;
  result?: string;
  message?: { content?: { type?: string; name?: string; input?: Record<string, unknown> }[] };
}

export class Runner {
  private running = new Map<string, ChildProcess>();
  private bin: string;
  private spawnImpl: typeof spawn;

  constructor(
    private store: Store,
    private zolt: Zolt,
    private opts: RunnerOptions = {},
  ) {
    this.bin = opts.claudeBin ?? process.env.ZOLT_CLAUDE_BIN ?? "claude";
    this.spawnImpl = opts.spawnImpl ?? spawn;
  }

  isRunning(taskId: string): boolean {
    return this.running.has(taskId);
  }

  /** Creates a task from the feed's start box and runs it. */
  async start(input: { prompt: string; folder: string; projectId?: string; name?: string }) {
    const project = input.projectId
      ? (this.store.project(input.projectId) ?? (await this.zolt.projectFor(input.folder)))
      : await this.zolt.projectFor(input.folder);
    const task = this.store.createTask({
      projectId: project.id,
      name: input.name?.trim() || taskName(input.prompt),
      named: Boolean(input.name?.trim()),
      agent: "claude",
      prompt: input.prompt,
      folder: input.folder,
    });
    this.store.addPost({ taskId: task.id, agent: "you", kind: "you", text: input.prompt });
    if (!input.name?.trim()) this.zolt.classifyLater(task.id);
    this.run(task.id, input.folder, ["-n", task.name, input.prompt]);
    return task;
  }

  /** Sends a reply to a task the runner owns, resuming its session if it has stopped. */
  reply(taskId: string): boolean {
    if (this.running.has(taskId)) return false;
    const session = this.lastSession(taskId);
    if (!session?.byRunner) return false;
    const pending = this.store.pendingReplies(taskId);
    if (!pending.length) return false;
    this.store.markSeen(pending.map((r) => r.id));
    const text = pending.map((r) => r.text).join("\n\n");
    this.run(taskId, session.cwd ?? process.cwd(), ["--resume", session.id, text]);
    return true;
  }

  lastSession(taskId: string): Session | undefined {
    return this.store.sessionsFor(taskId).at(-1);
  }

  private run(taskId: string, cwd: string, args: string[]): void {
    const mode = this.store.settings().permissionMode;
    const child = this.spawnImpl(
      this.bin,
      ["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", mode, ...args],
      {
        cwd,
        env: { ...process.env, ...this.opts.env, ZOLT_TASK: taskId, ZOLT_RUNNER: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    this.running.set(taskId, child);
    let sessionId: string | null = null;
    let finished = false;
    let stderr = "";
    child.stderr?.on("data", (d) => {
      stderr = (stderr + String(d)).slice(-2000);
    });
    const lines = createInterface({ input: child.stdout as NodeJS.ReadableStream });
    lines.on("line", (line) => {
      let msg: StreamLine;
      try {
        msg = JSON.parse(line) as StreamLine;
      } catch {
        return;
      }
      if (msg.session_id && msg.session_id !== sessionId) {
        sessionId = msg.session_id;
        this.store.upsertSession({
          id: sessionId,
          taskId,
          agent: "claude",
          cwd,
          byRunner: true,
          status: "running",
        });
      }
      if (msg.type === "assistant" && sessionId) {
        for (const c of msg.message?.content ?? []) {
          if (c.type === "tool_use") {
            this.store.recordActivity(sessionId, taskId, describeTool(c.name, c.input));
          }
        }
      }
      if (msg.type === "result") {
        finished = true;
        const text = msg.result?.trim() ? doneText(msg.result) : "Finished.";
        this.store.addOrRefreshDone({
          taskId,
          sessionId,
          agent: "claude",
          kind: msg.is_error ? "blocked" : "done",
          text,
        });
        if (!msg.is_error) this.store.setDone(taskId, true);
      }
    });
    child.on("error", (err) => {
      this.running.delete(taskId);
      this.store.addPost({
        taskId,
        agent: "claude",
        kind: "blocked",
        text: `Couldn’t start Claude Code: ${err.message}`,
      });
    });
    child.on("close", () => {
      this.running.delete(taskId);
      if (sessionId) this.store.setSessionStatus(sessionId, "stopped");
      if (!finished && sessionId) {
        this.store.addPost({
          taskId,
          sessionId,
          agent: "claude",
          kind: "blocked",
          text: stderr.trim()
            ? `Stopped before finishing: ${stderr.trim().split("\n").at(-1)}`
            : "Stopped before finishing.",
        });
      }
      // A reply that arrived mid-run and was not picked up by a hook goes out now.
      if (finished) this.reply(taskId);
      if (finished && sessionId && this.store.settings().openInApp) this.openInApp(taskId);
    });
  }

  /** Opens the task's latest session in the Claude desktop app. */
  openInApp(taskId: string): boolean {
    const session = this.lastSession(taskId);
    if (!session) return false;
    // `claude --desktop` needs a terminal, so `script` gives it one.
    const child = this.spawnImpl(
      "script",
      ["-q", "/dev/null", this.bin, "--desktop", "--resume", session.id],
      { cwd: session.cwd ?? process.cwd(), detached: true, stdio: "ignore", env: process.env },
    );
    child.on("error", () => {});
    child.unref();
    return true;
  }

  stop(taskId: string): boolean {
    const child = this.running.get(taskId);
    if (!child) return false;
    child.kill("SIGINT");
    return true;
  }

  stopAll(): void {
    for (const child of this.running.values()) child.kill("SIGINT");
  }
}
