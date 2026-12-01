// Zolt sorts sessions into projects and tasks. It files things on its own when the
// answer is plain (folder → project, first prompt → task name) and asks in the feed
// before anything you might disagree with (merging tasks, new projects).

import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { AgentKind, Project, Task } from "../types.js";
import type { Store } from "./store.js";
import { lastAssistantText, sessionNames } from "./transcript.js";

export type AskModel = (prompt: string) => Promise<string>;

const SMALL_WORDS = new Set(["and", "or", "the", "of", "a", "an", "to", "for", "in", "on"]);

export function projectName(folder: string): string {
  const base = basename(folder).replace(/\.[a-z]+$/i, "");
  const words = base.split(/[-_\s.]+/).filter(Boolean);
  if (!words.length) return "Unsorted";
  return words
    .map((w, i) => {
      if (w.length <= 3 && w === w.toUpperCase()) return w;
      if (i > 0 && SMALL_WORDS.has(w.toLowerCase())) return w.toLowerCase();
      if (w.length <= 3 && /^(swe|api|ui|ux|ios|ai|cli|mcp|sdk)$/i.test(w)) return w.toUpperCase();
      return w[0]?.toUpperCase() + w.slice(1);
    })
    .join(" ");
}

/** A short task name from the first line of a prompt. */
export function taskName(prompt: string): string {
  const line =
    prompt
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("<")) ?? "";
  const clean = line.replace(/^\/\S+\s*/, "").replace(/[`*_#>]/g, "");
  if (!clean) return "New session";
  // Keep the first clause when it says enough on its own.
  const clause = clean.split(/,|;|\.\s| and | then /i)[0]?.trim() ?? clean;
  const base = clause.split(/\s+/).length >= 3 ? clause : clean;
  const words = base.split(/\s+/).slice(0, 10);
  while (words.length > 3 && SMALL_WORDS.has(words.at(-1)?.toLowerCase() ?? "")) words.pop();
  const joined = words.join(" ");
  const short = joined.length > 60 ? `${joined.slice(0, 59).trimEnd()}…` : joined;
  return short[0]?.toUpperCase() + short.slice(1);
}

export function gitRoot(cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("git", ["rev-parse", "--show-toplevel"], { cwd, timeout: 3000 }, (err, out) => {
      resolve(err ? null : out.trim() || null);
    });
  });
}

/** Runs a hidden, unsaved Claude Code turn and returns its text. */
export function claudeAsk(bin = process.env.ZOLT_CLAUDE_BIN ?? "claude"): AskModel {
  return (prompt) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        bin,
        ["-p", "--no-session-persistence", "--model", "haiku", "--output-format", "text"],
        { env: { ...process.env, ZOLT_DISABLE: "1" }, stdio: ["pipe", "pipe", "pipe"] },
      );
      let out = "";
      let err = "";
      const timer = setTimeout(() => child.kill(), 90_000);
      child.stdout.on("data", (d) => {
        out += d;
      });
      child.stderr.on("data", (d) => {
        err += d;
      });
      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(out.trim());
        else reject(new Error(err.trim() || `claude exited with ${code}`));
      });
      child.stdin.end(prompt);
    });
}

/** How long a turn runs, and how many steps it takes, before Zolt posts its progress. */
export const PROGRESS_AFTER_MS = 5 * 60_000;
export const PROGRESS_MIN_STEPS = 5;

function listOf(items: string[], max: number, noun: string): string {
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  if (rest > 0)
    return `${shown.join(", ")} and ${rest} more ${rest === 1 ? noun.slice(0, -1) : noun}`;
  if (shown.length < 2) return shown.join("");
  return `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

/** A progress sentence built from Live steps, for when the model is off. */
export function progressText(steps: string[], minutes: number): string {
  const unique = (prefix: string) => [
    ...new Set(
      steps
        .filter((s) => s.startsWith(prefix))
        .map((s) => s.slice(prefix.length).trim())
        .filter((s) => s && s !== "a file"),
    ),
  ];
  const edited = unique("Editing ");
  const ran = unique("$ ").map((c) => (c.length > 40 ? `${c.slice(0, 39).trimEnd()}…` : c));
  const read = unique("Reading ");
  const parts: string[] = [];
  if (edited.length) parts.push(`edited ${listOf(edited, 3, "files")}`);
  if (ran.length) parts.push(`ran ${listOf(ran, 2, "commands")}`);
  if (!parts.length && read.length) parts.push(`read ${listOf(read, 3, "files")}`);
  if (!parts.length) parts.push(`took ${steps.length} steps`);
  return `In the last ${Math.max(1, minutes)} min: ${parts.join("; ")}.`;
}

function parseJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export class Zolt {
  private summaries = new Map<string, { text: string; at: number; tasks: number }>();
  private pending = new Set<string>();
  private progressing = new Set<string>();

  constructor(
    private store: Store,
    private ask: AskModel | null,
    private findRoot: (cwd: string) => Promise<string | null> = gitRoot,
  ) {}

  private modelOn(): boolean {
    return this.ask !== null && this.store.settings().zoltModel;
  }

  /** Picks the project for a working folder: your rules, then the git root, then the folder. */
  async projectFor(cwd: string | null | undefined): Promise<Project> {
    if (!cwd || cwd === homedir() || cwd === "/") {
      return this.store.createProject("Unsorted", null);
    }
    const rule = this.store.ruleFor(cwd);
    if (rule?.projectId) {
      const p = this.store.project(rule.projectId);
      if (p) return p;
    }
    const root = (await this.findRoot(cwd)) ?? cwd;
    const known = this.store.projectByFolder(root);
    if (known) return known;
    return this.store.createProject(projectName(root), root);
  }

  /** Creates the task for a session nobody told us about. */
  async newTask(input: {
    cwd?: string | null;
    agent: AgentKind;
    prompt?: string | null;
    title?: string | null;
  }): Promise<Task> {
    const project = await this.projectFor(input.cwd);
    const name = input.title ?? (input.prompt ? taskName(input.prompt) : "New session");
    const task = this.store.createTask({
      projectId: project.id,
      name,
      named: Boolean(input.title),
      agent: input.agent,
      prompt: input.prompt ?? null,
      folder: input.cwd ?? null,
    });
    if (input.prompt) this.classifyLater(task.id);
    return task;
  }

  /** The first prompt names a task that started without one. */
  firstPrompt(taskId: string, prompt: string): void {
    const task = this.store.task(taskId);
    if (!task || this.store.isNamed(task.id) || task.prompt) return;
    this.store.updateTask(task.id, { prompt });
    this.store.db.prepare("UPDATE tasks SET name = ? WHERE id = ?").run(taskName(prompt), task.id);
    this.store.changed();
    this.classifyLater(task.id);
  }

  private namesChecked = new Map<string, number>();

  /**
   * Names a task after its Claude Code session: the session's title when it has
   * one, else the first prompt in the transcript. This covers sessions that were
   * already running when the hooks were added. Reads the transcript at most once
   * a minute per session unless `force` is set.
   */
  async nameFromSession(
    taskId: string,
    sessionId: string,
    transcriptPath: string | undefined,
    force = false,
  ): Promise<void> {
    if (!transcriptPath) return;
    const last = this.namesChecked.get(sessionId) ?? 0;
    if (!force && this.store.now() - last < 60_000) return;
    this.namesChecked.set(sessionId, this.store.now());
    const { title, firstPrompt } = await sessionNames(transcriptPath);
    const task = this.store.task(taskId);
    const session = this.store.session(sessionId);
    if (!task || !session) return;
    if (firstPrompt && !task.prompt) this.firstPrompt(task.id, firstPrompt);
    if (!title || title === session.title) return;
    this.store.setSessionTitle(session.id, title);
    // A task with several sessions keeps its own name. A name you gave it in
    // Zoltbot stays too, unless it is the session's previous title.
    const alone = this.store.sessionsFor(task.id).length === 1;
    const fresh = this.store.task(task.id);
    if (!fresh || !alone) return;
    if (this.store.isNamed(fresh.id) && fresh.name !== session.title) return;
    this.store.updateTask(fresh.id, { name: title });
  }

  classifyLater(taskId: string): void {
    if (!this.modelOn() || this.pending.has(taskId)) return;
    this.pending.add(taskId);
    void this.classify(taskId)
      .catch(() => {})
      .finally(() => this.pending.delete(taskId));
  }

  /** Asks the model for a name and area, and whether this repeats another open task. */
  async classify(taskId: string): Promise<void> {
    const task = this.store.task(taskId);
    if (!task?.prompt || !this.ask) return;
    const others = this.store
      .openTasks(task.projectId)
      .filter((t) => t.id !== task.id && !t.doneAt)
      .slice(0, 15);
    const areas = [
      ...new Set(
        this.store
          .openTasks(task.projectId)
          .map((t) => t.area)
          .filter(Boolean),
      ),
    ];
    const prompt = [
      "You file coding-agent sessions into tasks. Reply with JSON only.",
      `Project: ${this.store.project(task.projectId)?.name ?? "Unknown"}`,
      `Areas used so far: ${areas.join(", ") || "none"}`,
      "Open tasks in this project:",
      ...others.map((t) => `- ${t.id}: ${t.name}`),
      "",
      "New session's first prompt:",
      task.prompt.slice(0, 2000),
      "",
      'Return {"name": "3 to 6 word task name, sentence case", "area": "one or two words such as App, Marketing, Operations", "same_as": "id of an open task this continues, or null"}',
    ].join("\n");
    const reply = parseJson(await this.ask(prompt));
    if (!reply) return;
    const fresh = this.store.task(task.id);
    if (!fresh) return;
    const name = typeof reply.name === "string" && reply.name.trim() ? reply.name.trim() : null;
    const area = typeof reply.area === "string" && reply.area.trim() ? reply.area.trim() : null;
    if (!this.store.isNamed(fresh.id) && name) {
      this.store.db.prepare("UPDATE tasks SET name = ? WHERE id = ?").run(name, fresh.id);
    }
    if (!fresh.area && area) this.store.updateTask(fresh.id, { area });
    this.store.changed();
    const same = typeof reply.same_as === "string" ? this.store.task(reply.same_as) : undefined;
    if (same && same.id !== fresh.id) this.proposeMerge(fresh.id, same.id);
  }

  proposeMerge(fromId: string, intoId: string): void {
    const from = this.store.task(fromId);
    const into = this.store.task(intoId);
    if (!from || !into) return;
    this.store.addPost({
      taskId: into.id,
      agent: "zolt",
      kind: "proposal",
      text: `“${from.name}” and “${into.name}” look like one task. Combine them?`,
      proposal: { type: "merge", fromTaskId: from.id, decision: null },
    });
  }

  /** Applies a decision on one of Zolt's proposals. */
  decide(postId: string, yes: boolean): void {
    const post = this.store.setProposalDecision(postId, yes ? "yes" : "no");
    if (!post?.proposal || !yes) return;
    const p = post.proposal;
    if (p.type === "merge" && p.fromTaskId) {
      this.store.mergeTask(p.fromTaskId, post.taskId);
    } else if (p.type === "project" && p.projectName) {
      const task = this.store.task(post.taskId);
      if (!task) return;
      const project = this.store.createProject(p.projectName, null);
      this.moveTask(task.id, project.id);
    } else if (p.type === "area" && p.area) {
      this.store.updateTask(post.taskId, { area: p.area });
    }
  }

  /** Moves a task and remembers the folder so later sessions land in the same place. */
  moveTask(taskId: string, projectId: string): void {
    const task = this.store.task(taskId);
    const project = this.store.project(projectId);
    if (!task || !project) return;
    this.store.updateTask(task.id, { projectId: project.id });
    if (task.folder && task.folder !== homedir()) {
      this.store.addRule({
        text: `Sessions in ${task.folder.replace(homedir(), "~")} go to ${project.name}`,
        folder: task.folder,
        projectId: project.id,
      });
    }
  }

  progressLater(taskId: string, sessionId: string, transcriptPath?: string): void {
    if (this.progressing.has(taskId)) return;
    this.progressing.add(taskId);
    void this.progress(taskId, sessionId, transcriptPath)
      .catch(() => {})
      .finally(() => this.progressing.delete(taskId));
  }

  /**
   * Posts what the agent has done during a long turn. It waits until the task has gone
   * PROGRESS_AFTER_MS without a post or prompt and has taken PROGRESS_MIN_STEPS steps,
   * and replaces its own previous update when nobody liked or replied to it.
   */
  async progress(taskId: string, sessionId: string, transcriptPath?: string): Promise<boolean> {
    if (!this.store.settings().progressPosts) return false;
    const task = this.store.task(taskId);
    const session = this.store.session(sessionId);
    if (!task || !session) return false;
    const now = this.store.now();
    const since = this.store.lastNews(task.id);
    if (now - since < PROGRESS_AFTER_MS) return false;
    const steps = this.store
      .stepsSince(task.id, since)
      .map((s) => s.step)
      .filter((s) => s !== "Thinking");
    if (steps.length < PROGRESS_MIN_STEPS) return false;
    const minutes = Math.round((now - since) / 60_000);
    let text = progressText(steps, minutes);
    if (this.modelOn() && this.ask) {
      const said = await lastAssistantText(transcriptPath);
      const prompt = [
        "A coding agent is partway through a task. Tell its owner what it has done so far.",
        "Reply with one plain sentence in the past tense, at most 200 characters.",
        "Name files, commands or results. No greeting, no quotes, no lead-in.",
        `Task: ${task.name}`,
        task.prompt ? `Request: ${task.prompt.slice(0, 800)}` : "",
        `Steps in the last ${minutes} min, oldest first:`,
        ...steps.slice(-40).map((s) => `- ${s}`),
        said ? `The agent last said: ${said.slice(-1500)}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      try {
        const reply = (await this.ask(prompt)).trim().replace(/^["“]|["”]$/g, "");
        if (reply) text = reply.length > 240 ? `${reply.slice(0, 239).trimEnd()}…` : reply;
      } catch {}
    }
    // The turn may have posted or ended while the model was writing.
    if (this.store.lastNews(task.id) !== since) return false;
    this.store.addOrRefreshProgress({
      taskId: task.id,
      sessionId: session.id,
      agent: session.agent,
      text,
    });
    return true;
  }

  /** One paragraph about a day, from the model when it is on. */
  async summary(date: string): Promise<string | undefined> {
    const view = this.store.today(date);
    if (!view.counts.tasks || !this.modelOn() || !this.ask) return undefined;
    const cached = this.summaries.get(date);
    const fresh = cached && Date.now() - cached.at < 20 * 60_000;
    if (cached && (fresh || cached.tasks === view.counts.tasks)) return cached.text;
    const lines = view.projects.flatMap((p) =>
      p.tasks.map((t) => `- ${p.name} / ${t.name} [${t.state}]: ${t.outcome ?? ""}`.slice(0, 300)),
    );
    const prompt = [
      "Write two plain sentences summing up this day of agent work for its owner.",
      "Name the main results and anything that needs them. No greeting, no lists.",
      ...lines,
    ].join("\n");
    try {
      const text = (await this.ask(prompt)).trim();
      if (text) this.summaries.set(date, { text, at: Date.now(), tasks: view.counts.tasks });
      return text || undefined;
    } catch {
      return cached?.text;
    }
  }
}
