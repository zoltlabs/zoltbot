import { randomUUID } from "node:crypto";
import type {
  AgentKind,
  Feed,
  FeedPost,
  LiveView,
  Option,
  OrganizeView,
  Post,
  PostKind,
  Project,
  Proposal,
  Reply,
  Rule,
  Session,
  Settings,
  Task,
  TaskDetail,
  TaskState,
  TaskView,
  TodayView,
} from "../types.js";
import type { Db } from "./db.js";

const MINUTE = 60_000;
/** A session with no hook call for this long no longer counts as working. */
const STALE = 15 * MINUTE;
const BAR_MINUTES = 20;

export const DEFAULT_SETTINGS: Settings = {
  openInApp: true,
  zoltModel: true,
  progressPosts: true,
  permissionMode: "acceptEdits",
};

type Row = Record<string, unknown>;

export function newId(): string {
  return randomUUID().replace(/-/g, "").slice(0, 12);
}

function str(v: unknown): string {
  return typeof v === "string" ? v : String(v ?? "");
}
function strOrNull(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v);
}
function num(v: unknown): number {
  return typeof v === "number" ? v : Number(v ?? 0);
}
function numOrNull(v: unknown): number | null {
  return v === null || v === undefined ? null : Number(v);
}

function toProject(r: Row): Project {
  return { id: str(r.id), name: str(r.name), folder: strOrNull(r.folder) };
}

function toTask(r: Row): Task {
  return {
    id: str(r.id),
    projectId: str(r.project_id),
    name: str(r.name),
    area: strOrNull(r.area),
    agent: str(r.agent) as AgentKind,
    prompt: strOrNull(r.prompt),
    folder: strOrNull(r.folder),
    doneAt: numOrNull(r.done_at),
    createdAt: num(r.created_at),
    updatedAt: num(r.updated_at),
  };
}

function toSession(r: Row): Session {
  return {
    id: str(r.id),
    taskId: str(r.task_id),
    agent: str(r.agent) as AgentKind,
    cwd: strOrNull(r.cwd),
    title: strOrNull(r.title),
    status: str(r.status) as Session["status"],
    startedAt: num(r.started_at),
    lastAt: num(r.last_at),
    byRunner: num(r.by_runner) === 1,
  };
}

function toReply(r: Row): Reply {
  return {
    id: str(r.id),
    from: str(r.author) as Reply["from"],
    text: str(r.text),
    createdAt: num(r.created_at),
    seenAt: numOrNull(r.seen_at),
  };
}

function toRule(r: Row): Rule {
  return {
    id: str(r.id),
    text: str(r.text),
    folder: strOrNull(r.folder),
    projectId: strOrNull(r.project_id),
    createdAt: num(r.created_at),
  };
}

export function dayKey(at: number): string {
  const d = new Date(at);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function dayRange(date: string): [number, number] {
  const [y, m, d] = date.split("-").map(Number);
  const start = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1).getTime();
  const end = new Date(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + 1).getTime();
  return [start, end];
}

export interface NewPost {
  taskId: string;
  sessionId?: string | null;
  agent: AgentKind;
  kind: PostKind;
  text: string;
  options?: Option[];
  link?: string | null;
  proposal?: Proposal | null;
  auto?: boolean;
}

export class Store {
  private listeners = new Set<() => void>();

  constructor(
    readonly db: Db,
    readonly now: () => number = Date.now,
  ) {}

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  changed(): void {
    for (const fn of this.listeners) fn();
  }

  private all(sql: string, ...params: (string | number | null)[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }
  private get(sql: string, ...params: (string | number | null)[]): Row | undefined {
    return this.db.prepare(sql).get(...params) as Row | undefined;
  }
  private run(sql: string, ...params: (string | number | null)[]): void {
    this.db.prepare(sql).run(...params);
  }

  // ---------- settings ----------

  settings(): Settings {
    const out: Settings = { ...DEFAULT_SETTINGS };
    for (const r of this.all("SELECT key, value FROM settings")) {
      const key = str(r.key) as keyof Settings;
      if (key in out) (out as unknown as Record<string, unknown>)[key] = JSON.parse(str(r.value));
    }
    return out;
  }

  setSettings(patch: Partial<Settings>): Settings {
    for (const [key, value] of Object.entries(patch)) {
      if (!(key in DEFAULT_SETTINGS) || value === undefined) continue;
      this.run(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        key,
        JSON.stringify(value),
      );
    }
    this.changed();
    return this.settings();
  }

  // ---------- projects ----------

  projects(): Project[] {
    return this.all("SELECT * FROM projects ORDER BY name COLLATE NOCASE").map(toProject);
  }

  project(id: string): Project | undefined {
    const r = this.get("SELECT * FROM projects WHERE id = ?", id);
    return r ? toProject(r) : undefined;
  }

  projectByName(name: string): Project | undefined {
    const r = this.get("SELECT * FROM projects WHERE name = ? COLLATE NOCASE", name);
    return r ? toProject(r) : undefined;
  }

  projectByFolder(folder: string): Project | undefined {
    const r = this.get("SELECT * FROM projects WHERE folder = ?", folder);
    return r ? toProject(r) : undefined;
  }

  createProject(name: string, folder: string | null): Project {
    const existing = this.projectByName(name);
    if (existing) return existing;
    const id = newId();
    this.run(
      "INSERT INTO projects (id, name, folder, created_at) VALUES (?, ?, ?, ?)",
      id,
      name,
      folder,
      this.now(),
    );
    return { id, name, folder };
  }

  renameProject(id: string, name: string): void {
    this.run("UPDATE projects SET name = ? WHERE id = ?", name, id);
    this.changed();
  }

  // ---------- tasks ----------

  createTask(input: {
    projectId: string;
    name: string;
    named?: boolean;
    agent: AgentKind;
    prompt?: string | null;
    folder?: string | null;
    area?: string | null;
  }): Task {
    const id = newId();
    const at = this.now();
    this.run(
      `INSERT INTO tasks (id, project_id, name, named, area, agent, prompt, folder, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.projectId,
      input.name,
      input.named ? 1 : 0,
      input.area ?? null,
      input.agent,
      input.prompt ?? null,
      input.folder ?? null,
      at,
      at,
    );
    this.changed();
    const task = this.task(id);
    if (!task) throw new Error("task was not saved");
    return task;
  }

  task(id: string): Task | undefined {
    const r = this.get("SELECT * FROM tasks WHERE id = ?", id);
    if (!r) return undefined;
    const into = strOrNull(r.merged_into);
    return into ? this.task(into) : toTask(r);
  }

  isNamed(id: string): boolean {
    return num(this.get("SELECT named FROM tasks WHERE id = ?", id)?.named) === 1;
  }

  updateTask(
    id: string,
    patch: { name?: string; area?: string | null; projectId?: string; prompt?: string },
  ): void {
    const t = this.task(id);
    if (!t) return;
    this.run(
      "UPDATE tasks SET name = ?, named = ?, area = ?, project_id = ?, prompt = ?, updated_at = ? WHERE id = ?",
      patch.name ?? t.name,
      patch.name !== undefined || this.isNamed(t.id) ? 1 : 0,
      patch.area === undefined ? t.area : patch.area,
      patch.projectId ?? t.projectId,
      patch.prompt ?? t.prompt,
      this.now(),
      t.id,
    );
    this.changed();
  }

  touchTask(id: string): void {
    this.run("UPDATE tasks SET updated_at = ? WHERE id = ?", this.now(), id);
  }

  setDone(id: string, done: boolean): void {
    this.run(
      "UPDATE tasks SET done_at = ?, updated_at = ? WHERE id = ?",
      done ? this.now() : null,
      this.now(),
      id,
    );
    this.changed();
  }

  /** Moves everything from one task into another and hides the first. */
  mergeTask(fromId: string, intoId: string): void {
    if (fromId === intoId) return;
    for (const table of ["sessions", "posts", "replies", "activity"]) {
      this.run(`UPDATE ${table} SET task_id = ? WHERE task_id = ?`, intoId, fromId);
    }
    this.run("UPDATE tasks SET merged_into = ? WHERE id = ?", intoId, fromId);
    this.run("UPDATE tasks SET merged_into = ? WHERE merged_into = ?", intoId, fromId);
    this.touchTask(intoId);
    this.changed();
  }

  mergedInto(id: string): { id: string; name: string }[] {
    return this.all("SELECT id, name FROM tasks WHERE merged_into = ?", id).map((r) => ({
      id: str(r.id),
      name: str(r.name),
    }));
  }

  openTasks(projectId?: string): Task[] {
    const rows = projectId
      ? this.all(
          "SELECT * FROM tasks WHERE merged_into IS NULL AND project_id = ? ORDER BY updated_at DESC",
          projectId,
        )
      : this.all("SELECT * FROM tasks WHERE merged_into IS NULL ORDER BY updated_at DESC");
    return rows.map(toTask);
  }

  // ---------- sessions ----------

  session(id: string): Session | undefined {
    const r = this.get("SELECT * FROM sessions WHERE id = ?", id);
    return r ? toSession(r) : undefined;
  }

  /**
   * The latest running session in this folder or one above it. Agents other than
   * Claude Code don't tell `zolt` their session, so their posts find it this way.
   */
  runningSessionIn(cwd: string): Session | undefined {
    const r = this.get(
      `SELECT * FROM sessions WHERE status = 'running' AND cwd IS NOT NULL
         AND (? = cwd OR substr(?, 1, length(cwd) + 1) = cwd || '/')
       ORDER BY last_at DESC LIMIT 1`,
      cwd,
      cwd,
    );
    return r ? toSession(r) : undefined;
  }

  sessionsFor(taskId: string): Session[] {
    return this.all("SELECT * FROM sessions WHERE task_id = ? ORDER BY started_at", taskId).map(
      toSession,
    );
  }

  upsertSession(input: {
    id: string;
    taskId: string;
    agent: AgentKind;
    cwd?: string | null;
    title?: string | null;
    byRunner?: boolean;
    status?: Session["status"];
  }): Session {
    const at = this.now();
    const existing = this.session(input.id);
    if (existing) {
      this.run(
        "UPDATE sessions SET status = ?, last_at = ?, title = COALESCE(?, title), by_runner = MAX(by_runner, ?) WHERE id = ?",
        input.status ?? existing.status,
        at,
        input.title ?? null,
        input.byRunner ? 1 : 0,
        input.id,
      );
    } else {
      this.run(
        `INSERT INTO sessions (id, task_id, agent, cwd, title, status, by_runner, started_at, last_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        input.id,
        input.taskId,
        input.agent,
        input.cwd ?? null,
        input.title ?? null,
        input.status ?? "running",
        input.byRunner ? 1 : 0,
        at,
        at,
      );
    }
    this.touchTask(input.taskId);
    this.changed();
    const s = this.session(input.id);
    if (!s) throw new Error("session was not saved");
    return s;
  }

  setSessionTitle(id: string, title: string): void {
    this.run("UPDATE sessions SET title = ? WHERE id = ?", title, id);
    this.changed();
  }

  setSessionStatus(id: string, status: Session["status"]): void {
    this.run("UPDATE sessions SET status = ?, last_at = ? WHERE id = ?", status, this.now(), id);
    this.changed();
  }

  // ---------- posts ----------

  addPost(input: NewPost): Post {
    const id = newId();
    this.run(
      `INSERT INTO posts (id, task_id, session_id, agent, kind, text, options, link, proposal, auto, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.taskId,
      input.sessionId ?? null,
      input.agent,
      input.kind,
      input.text,
      JSON.stringify(input.options ?? []),
      input.link ?? null,
      input.proposal ? JSON.stringify(input.proposal) : null,
      input.auto ? 1 : 0,
      this.now(),
    );
    this.touchTask(input.taskId);
    if (input.kind !== "done" && input.kind !== "proposal") {
      this.run("UPDATE tasks SET done_at = NULL WHERE id = ?", input.taskId);
    }
    this.changed();
    const post = this.post(id);
    if (!post) throw new Error("post was not saved");
    return post;
  }

  /** The task's latest post when nobody has liked or replied to it. */
  private untouchedLast(taskId: string): Row | undefined {
    const last = this.get(
      "SELECT * FROM posts WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      taskId,
    );
    if (!last || num(last.liked) !== 0) return undefined;
    const replies = num(
      this.get("SELECT COUNT(*) AS n FROM replies WHERE post_id = ?", str(last.id))?.n,
    );
    return replies === 0 ? last : undefined;
  }

  private rewrite(id: string, input: NewPost): Post | undefined {
    this.run(
      "UPDATE posts SET kind = ?, text = ?, auto = ?, created_at = ?, session_id = COALESCE(?, session_id) WHERE id = ?",
      input.kind,
      input.text,
      input.auto ? 1 : 0,
      this.now(),
      input.sessionId ?? null,
      id,
    );
    this.touchTask(input.taskId);
    this.changed();
    return this.post(id);
  }

  /**
   * Posts a Done message. It replaces the task's latest post when that post is an
   * untouched Done post or an untouched progress update, so a task keeps one card.
   */
  addOrRefreshDone(input: NewPost): Post {
    const last = this.untouchedLast(input.taskId);
    if (last && (str(last.kind) === "done" || num(last.auto) === 1)) {
      const post = this.rewrite(str(last.id), input);
      if (post) return post;
    }
    return this.addPost(input);
  }

  /** Posts a progress update, replacing the task's previous one if nobody touched it. */
  addOrRefreshProgress(input: Omit<NewPost, "kind" | "auto">): Post {
    const post = { ...input, kind: "update" as const, auto: true };
    const last = this.untouchedLast(input.taskId);
    if (last && num(last.auto) === 1 && str(last.kind) === "update") {
      const out = this.rewrite(str(last.id), post);
      if (out) return out;
    }
    return this.addPost(post);
  }

  /** When the task last got a post or a prompt, whichever is later. */
  lastNews(taskId: string): number {
    const post = num(
      this.get("SELECT MAX(created_at) AS at FROM posts WHERE task_id = ?", taskId)?.at,
    );
    const prompt = num(
      this.get("SELECT MAX(at) AS at FROM activity WHERE task_id = ? AND step = 'Thinking'", taskId)
        ?.at,
    );
    return Math.max(post, prompt);
  }

  /** Steps recorded for a task since a time, oldest first. */
  stepsSince(taskId: string, since: number): { step: string; at: number }[] {
    return this.all(
      "SELECT step, at FROM activity WHERE task_id = ? AND at > ? ORDER BY at, rowid",
      taskId,
      since,
    ).map((r) => ({ step: str(r.step), at: num(r.at) }));
  }

  private toPost(r: Row): Post {
    const id = str(r.id);
    return {
      id,
      taskId: str(r.task_id),
      sessionId: strOrNull(r.session_id),
      agent: str(r.agent) as AgentKind,
      kind: str(r.kind) as PostKind,
      text: str(r.text),
      options: JSON.parse(str(r.options) || "[]") as Option[],
      answer: strOrNull(r.answer),
      link: strOrNull(r.link),
      proposal: r.proposal ? (JSON.parse(str(r.proposal)) as Proposal) : null,
      liked: num(r.liked) === 1,
      auto: num(r.auto) === 1,
      createdAt: num(r.created_at),
      replies: this.all("SELECT * FROM replies WHERE post_id = ? ORDER BY created_at", id).map(
        toReply,
      ),
    };
  }

  post(id: string): Post | undefined {
    const r = this.get("SELECT * FROM posts WHERE id = ?", id);
    return r ? this.toPost(r) : undefined;
  }

  like(id: string, liked: boolean): void {
    this.run("UPDATE posts SET liked = ? WHERE id = ?", liked ? 1 : 0, id);
    this.changed();
  }

  /** Records an answer and queues it for the agent like any other reply. */
  answer(id: string, answer: string): Post | undefined {
    const post = this.post(id);
    if (!post) return undefined;
    this.run("UPDATE posts SET answer = ? WHERE id = ?", answer, id);
    this.addReply({ postId: id, taskId: post.taskId, from: "you", text: answer });
    return this.post(id);
  }

  setProposalDecision(id: string, decision: "yes" | "no"): Post | undefined {
    const post = this.post(id);
    if (!post?.proposal) return undefined;
    const proposal: Proposal = { ...post.proposal, decision };
    this.run("UPDATE posts SET proposal = ? WHERE id = ?", JSON.stringify(proposal), id);
    this.changed();
    return this.post(id);
  }

  // ---------- replies ----------

  addReply(input: { postId?: string | null; taskId: string; from: Reply["from"]; text: string }) {
    const id = newId();
    const at = this.now();
    this.run(
      "INSERT INTO replies (id, post_id, task_id, author, text, created_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id,
      input.postId ?? null,
      input.taskId,
      input.from,
      input.text,
      at,
      input.from === "you" ? null : at,
    );
    this.touchTask(input.taskId);
    this.changed();
    return id;
  }

  /** Your replies on a task that no agent has picked up yet. */
  pendingReplies(taskId: string): (Reply & { postId: string | null })[] {
    return this.all(
      "SELECT * FROM replies WHERE task_id = ? AND author = 'you' AND seen_at IS NULL ORDER BY created_at",
      taskId,
    ).map((r) => ({ ...toReply(r), postId: strOrNull(r.post_id) }));
  }

  markSeen(ids: string[]): void {
    const at = this.now();
    for (const id of ids) this.run("UPDATE replies SET seen_at = ? WHERE id = ?", at, id);
    if (ids.length) this.changed();
  }

  /** Replies sent from the task page rather than under a post. */
  taskReplies(taskId: string): Reply[] {
    return this.all(
      "SELECT * FROM replies WHERE task_id = ? AND post_id IS NULL ORDER BY created_at",
      taskId,
    ).map(toReply);
  }

  // ---------- activity ----------

  recordActivity(sessionId: string, taskId: string, step: string): void {
    const at = this.now();
    this.run(
      "INSERT INTO activity (session_id, task_id, step, at) VALUES (?, ?, ?, ?)",
      sessionId,
      taskId,
      step.slice(0, 200),
      at,
    );
    this.run("UPDATE sessions SET status = 'running', last_at = ? WHERE id = ?", at, sessionId);
    this.touchTask(taskId);
    this.changed();
  }

  // ---------- rules ----------

  rules(): Rule[] {
    return this.all("SELECT * FROM rules ORDER BY created_at DESC").map(toRule);
  }

  addRule(input: { text: string; folder?: string | null; projectId?: string | null }): Rule {
    const id = newId();
    if (input.folder) this.run("DELETE FROM rules WHERE folder = ?", input.folder);
    this.run(
      "INSERT INTO rules (id, text, folder, project_id, created_at) VALUES (?, ?, ?, ?, ?)",
      id,
      input.text,
      input.folder ?? null,
      input.projectId ?? null,
      this.now(),
    );
    this.changed();
    return toRule(this.get("SELECT * FROM rules WHERE id = ?", id) as Row);
  }

  deleteRule(id: string): void {
    this.run("DELETE FROM rules WHERE id = ?", id);
    this.changed();
  }

  /** The project a folder rule sends this folder to, longest match first. */
  ruleFor(folder: string): Rule | undefined {
    return this.rules()
      .filter((r) => r.folder && (folder === r.folder || folder.startsWith(`${r.folder}/`)))
      .sort((a, b) => (b.folder?.length ?? 0) - (a.folder?.length ?? 0))[0];
  }

  // ---------- views ----------

  private needsYou(post: Post, task: Task, laterYouReply: boolean): boolean {
    if (post.kind === "proposal") return post.proposal?.decision === null;
    if (task.doneAt && task.doneAt > post.createdAt) return false;
    if (post.kind === "question") return post.answer === null && !laterYouReply;
    return false;
  }

  private feedPost(post: Post, task: Task, project: Project | undefined): FeedPost {
    const laterYou =
      num(
        this.get(
          "SELECT COUNT(*) AS n FROM replies WHERE task_id = ? AND author = 'you' AND created_at >= ?",
          task.id,
          post.createdAt,
        )?.n,
      ) > 0;
    let needsYou = this.needsYou(post, task, laterYou);
    if (post.kind === "blocked") {
      const latest = this.get(
        "SELECT id FROM posts WHERE task_id = ? AND kind != 'proposal' ORDER BY created_at DESC, rowid DESC LIMIT 1",
        task.id,
      );
      needsYou = str(latest?.id) === post.id && !laterYou && !task.doneAt;
    }
    return {
      ...post,
      taskName: task.name,
      projectId: task.projectId,
      projectName: project?.name ?? "",
      needsYou,
    };
  }

  taskView(task: Task): TaskView {
    const at = this.now();
    const sessions = this.sessionsFor(task.id);
    const working = sessions.some((s) => s.status === "running" && at - s.lastAt < STALE);
    const posts = this.all(
      "SELECT * FROM posts WHERE task_id = ? ORDER BY created_at DESC LIMIT 20",
      task.id,
    ).map((r) => this.toPost(r));
    const project = this.project(task.projectId);
    const needs = posts.map((p) => this.feedPost(p, task, project)).filter((p) => p.needsYou);
    let state: TaskState = "idle";
    if (needs.some((p) => p.kind === "blocked")) state = "blocked";
    else if (needs.length) state = "waiting";
    else if (working) state = "working";
    else if (task.doneAt) state = "done";

    const since = at - BAR_MINUTES * MINUTE;
    const bars = new Array<number>(BAR_MINUTES).fill(0);
    const rows = this.all(
      "SELECT step, at FROM activity WHERE task_id = ? AND at >= ? ORDER BY at",
      task.id,
      since,
    );
    for (const r of rows) {
      const i = Math.min(BAR_MINUTES - 1, Math.floor((num(r.at) - since) / MINUTE));
      bars[i] = (bars[i] ?? 0) + 1;
    }
    const last = rows.at(-1);
    return {
      ...task,
      projectName: project?.name ?? "",
      state,
      step: working && last ? str(last.step) : null,
      bars,
      sessions,
      postCount: num(this.get("SELECT COUNT(*) AS n FROM posts WHERE task_id = ?", task.id)?.n),
    };
  }

  feed(filter: { projectId?: string; limit?: number } = {}): Feed {
    const limit = filter.limit ?? 60;
    const rows = filter.projectId
      ? this.all(
          `SELECT p.* FROM posts p JOIN tasks t ON t.id = p.task_id
           WHERE t.project_id = ? ORDER BY p.created_at DESC LIMIT ?`,
          filter.projectId,
          limit,
        )
      : this.all("SELECT * FROM posts ORDER BY created_at DESC LIMIT ?", limit);
    const posts = this.decorate(rows);

    const openRows = this.all(
      `SELECT p.* FROM posts p WHERE
         (p.kind = 'question' AND p.answer IS NULL) OR
         (p.kind = 'blocked') OR
         (p.kind = 'proposal' AND json_extract(p.proposal, '$.decision') IS NULL)
       ORDER BY p.created_at DESC LIMIT 200`,
    );
    const allNeeds = this.decorate(openRows).filter((p) => p.needsYou);
    const needs = filter.projectId
      ? allNeeds.filter((p) => p.projectId === filter.projectId)
      : allNeeds;

    const tasks = this.openTasks().map((t) => this.taskView(t));
    const projects = this.projects().map((p) => {
      const own = tasks.filter((t) => t.projectId === p.id);
      const state: TaskState = own.some((t) => t.state === "blocked" || t.state === "waiting")
        ? "waiting"
        : own.some((t) => t.state === "working")
          ? "working"
          : "idle";
      const rank = (t: TaskView) => (t.state === "working" ? 1 : 0);
      const open = own
        .filter((t) => t.state === "working" || t.state === "waiting" || t.state === "blocked")
        .sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt)
        .map((t) => ({ id: t.id, name: t.name, state: t.state }));
      return { ...p, count: allNeeds.filter((n) => n.projectId === p.id).length, state, open };
    });
    return {
      needs,
      posts: posts.filter((p) => !needs.some((n) => n.id === p.id)),
      projects,
      needsCount: allNeeds.length,
      working: tasks.filter((t) => t.state === "working"),
    };
  }

  private decorate(rows: Row[]): FeedPost[] {
    const out: FeedPost[] = [];
    for (const r of rows) {
      const post = this.toPost(r);
      const task = this.task(post.taskId);
      if (!task) continue;
      out.push(this.feedPost(post, task, this.project(task.projectId)));
    }
    return out;
  }

  taskDetail(id: string): TaskDetail | undefined {
    const task = this.task(id);
    if (!task) return undefined;
    const rows = this.all("SELECT * FROM posts WHERE task_id = ? ORDER BY created_at", task.id);
    return {
      task: this.taskView(task),
      posts: this.decorate(rows),
      merged: this.mergedInto(task.id),
    };
  }

  live(): LiveView {
    const order: Record<TaskState, number> = {
      waiting: 0,
      blocked: 1,
      working: 2,
      done: 3,
      idle: 4,
    };
    const since = this.now() - 12 * 60 * MINUTE;
    const tasks = this.openTasks()
      .filter((t) => t.updatedAt >= since)
      .map((t) => this.taskView(t))
      .sort((a, b) => order[a.state] - order[b.state] || b.updatedAt - a.updatedAt);
    const projects = new Map<string, { id: string; name: string; tasks: TaskView[] }>();
    for (const t of tasks) {
      const group = projects.get(t.projectId) ?? {
        id: t.projectId,
        name: t.projectName,
        tasks: [],
      };
      group.tasks.push(t);
      projects.set(t.projectId, group);
    }
    return {
      projects: [...projects.values()],
      working: tasks.filter((t) => t.state === "working").length,
      needs: tasks.filter((t) => t.state === "waiting" || t.state === "blocked").length,
    };
  }

  /** Tasks with any session, post or activity on the given local day. */
  tasksOn(date: string): TaskView[] {
    const [start, end] = dayRange(date);
    const ids = this.all(
      `SELECT DISTINCT id FROM (
         SELECT id FROM tasks WHERE created_at >= ?1 AND created_at < ?2
         UNION SELECT task_id AS id FROM posts WHERE created_at >= ?1 AND created_at < ?2
         UNION SELECT task_id AS id FROM activity WHERE at >= ?1 AND at < ?2
       )`,
      start,
      end,
    ).map((r) => str(r.id));
    const seen = new Set<string>();
    const out: TaskView[] = [];
    for (const id of ids) {
      const task = this.task(id);
      if (!task || seen.has(task.id)) continue;
      seen.add(task.id);
      out.push(this.taskView(task));
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  today(date: string, summary?: string): TodayView {
    const [start, end] = dayRange(date);
    const tasks = this.tasksOn(date);
    const projects = new Map<string, TodayView["projects"][number]>();
    for (const t of tasks) {
      const outcome = this.get(
        `SELECT text FROM posts WHERE task_id = ? AND kind != 'proposal' AND created_at >= ? AND created_at < ?
         ORDER BY created_at DESC LIMIT 1`,
        t.id,
        start,
        end,
      );
      const group = projects.get(t.projectId) ?? {
        id: t.projectId,
        name: t.projectName,
        tasks: [],
      };
      group.tasks.push({ ...t, outcome: outcome ? str(outcome.text) : null });
      projects.set(t.projectId, group);
    }
    const counts = {
      tasks: tasks.length,
      done: tasks.filter((t) => t.state === "done").length,
      working: tasks.filter((t) => t.state === "working").length,
      needs: tasks.filter((t) => t.state === "waiting" || t.state === "blocked").length,
    };
    return {
      date,
      summary: summary ?? fallbackSummary(counts, projects.size),
      counts,
      projects: [...projects.values()].sort((a, b) => b.tasks.length - a.tasks.length),
    };
  }

  organize(): OrganizeView {
    const since = this.now() - 24 * 60 * MINUTE;
    const proposals = this.decorate(
      this.all(
        `SELECT * FROM posts WHERE kind = 'proposal' AND json_extract(proposal, '$.decision') IS NULL
         ORDER BY created_at DESC`,
      ),
    ).map((p) => ({
      ...p,
      fromTaskName: p.proposal?.fromTaskId
        ? (this.task(p.proposal.fromTaskId)?.name ?? null)
        : null,
    }));
    // Tasks a proposal is about stay on the board even when they are older than a day.
    const asked = new Set(proposals.flatMap((p) => [p.taskId, p.proposal?.fromTaskId ?? ""]));
    const tasks = this.openTasks().filter((t) => t.updatedAt >= since || asked.has(t.id));
    const projects = this.projects()
      .map((p) => {
        const own = tasks.filter((t) => t.projectId === p.id).map((t) => this.taskView(t));
        const areas = new Map<string | null, { id: string; name: string; state: TaskState }[]>();
        for (const t of own) {
          const list = areas.get(t.area) ?? [];
          list.push({ id: t.id, name: t.name, state: t.state });
          areas.set(t.area, list);
        }
        return {
          id: p.id,
          name: p.name,
          folder: p.folder,
          areas: [...areas.entries()].map(([area, list]) => ({ area, tasks: list })),
        };
      })
      .filter((p) => p.areas.length > 0);
    return { projects, proposals, rules: this.rules() };
  }
}

function fallbackSummary(
  counts: { tasks: number; done: number; working: number; needs: number },
  projects: number,
): string {
  if (counts.tasks === 0) return "Nothing happened on this day.";
  const parts = [`${counts.tasks} ${counts.tasks === 1 ? "task" : "tasks"} across ${projects}`];
  parts[0] += projects === 1 ? " project." : " projects.";
  const tail: string[] = [];
  if (counts.done) tail.push(`${counts.done} done`);
  if (counts.working) tail.push(`${counts.working} still working`);
  if (counts.needs) tail.push(`${counts.needs} need you`);
  if (tail.length) parts.push(`${tail.join(", ")}.`);
  return parts.join(" ").replace(/^./, (c) => c.toUpperCase());
}
