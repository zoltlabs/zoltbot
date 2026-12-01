import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ANTIGRAVITY_GROUP,
  CODEX_EVENTS,
  install,
  isInstalled,
  withAntigravityHooks,
  withCursorHooks,
  withHooks,
} from "../connect.js";
import { toAgentOutput, toHookInput } from "./agents.js";
import { createApp } from "./api.js";
import { openDb } from "./db.js";
import { describeTool, doneText, Hooks } from "./hooks.js";
import { Runner } from "./runner.js";
import { dayKey, Store } from "./store.js";
import { PROGRESS_AFTER_MS, progressText, projectName, taskName, Zolt } from "./zolt.js";

const TOKEN = "test-token";

function setup(ask: ((p: string) => Promise<string>) | null = null, claudeBin?: string) {
  const store = new Store(openDb(":memory:"));
  store.setSettings({ openInApp: false });
  const zolt = new Zolt(store, ask, async (cwd) =>
    cwd.startsWith("/repo/app") ? "/repo/app" : null,
  );
  const hooks = new Hooks(store, zolt);
  const runner = new Runner(store, zolt, claudeBin ? { claudeBin } : {});
  return { store, zolt, hooks, runner };
}

async function listen(deps: ReturnType<typeof setup>): Promise<{ server: Server; base: string }> {
  const handle = createApp({ ...deps, token: TOKEN });
  const server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return { server, base: `http://127.0.0.1:${port}/api` };
}

function api(base: string, path: string, body?: unknown, token = TOKEN) {
  return fetch(`${base}${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

describe("naming", () => {
  it("names projects from folders", () => {
    expect(projectName("/Users/you/Projects/swe-quiz")).toBe("SWE Quiz");
    expect(projectName("/x/life_rpg")).toBe("Life Rpg");
    expect(projectName("/x/zoltbot")).toBe("Zoltbot");
  });

  it("names tasks from the first prompt line", () => {
    expect(taskName("fix the login bug on the settings page and then add tests please")).toBe(
      "Fix the login bug on the settings page",
    );
    expect(taskName("/review\n")).toBe("New session");
    expect(taskName("Rewrite the landing page hero and make two options")).toBe(
      "Rewrite the landing page hero",
    );
    expect(taskName("Add a daily streak counter to the home screen")).toBe(
      "Add a daily streak counter to the home screen",
    );
  });

  it("describes tool calls for Live", () => {
    expect(describeTool("Edit", { file_path: "/a/b/feed.tsx" })).toBe("Editing feed.tsx");
    expect(describeTool("Bash", { command: "pnpm test" })).toBe("$ pnpm test");
    expect(describeTool("mcp__github__create_pr", {})).toBe("create_pr");
  });

  it("keeps the first paragraph of a final message", () => {
    expect(doneText("## Done\n\nShipped the page.\n\nDetails…")).toBe("Done");
    expect(doneText("Shipped the hero.\n\n```diff\n```")).toBe("Shipped the hero.");
    expect(doneText('```json { "choice": "pray", "said_aloud": "We go." } ```')).toBe(
      "Choice: pray\nSaid aloud: We go.",
    );
    expect(doneText('{"choice": "pray", "tries": 2}')).toBe("Choice: pray\nTries: 2");
  });
});

describe("hooks", () => {
  it("files a session into a project and task, and posts when it stops", async () => {
    const { store, hooks } = setup();
    const start = await hooks.handle({
      hook_event_name: "SessionStart",
      session_id: "s1",
      cwd: "/repo/app/src",
    });
    expect(start?.hookSpecificOutput?.additionalContext).toContain("zolt post");
    await hooks.handle({
      hook_event_name: "UserPromptSubmit",
      session_id: "s1",
      prompt: "Add a streak counter to the home screen",
    });
    await hooks.handle({
      hook_event_name: "PostToolUse",
      session_id: "s1",
      tool_name: "Edit",
      tool_input: { file_path: "/repo/app/src/Home.tsx" },
    });
    const live = store.live();
    expect(live.projects[0]?.name).toBe("App");
    const task = live.projects[0]?.tasks[0];
    expect(task?.name).toBe("Add a streak counter to the home screen");
    expect(task?.state).toBe("working");
    expect(task?.step).toBe("Editing Home.tsx");
    expect(store.feed().projects.find((p) => p.name === "App")?.open).toEqual([
      { id: task?.id, name: "Add a streak counter to the home screen", state: "working" },
    ]);

    await hooks.handle({
      hook_event_name: "Stop",
      session_id: "s1",
      last_assistant_message: "Added the streak counter.\n\nIt reads from the store.",
    });
    const feed = store.feed();
    expect(feed.posts[0]?.kind).toBe("done");
    expect(feed.posts[0]?.text).toBe("Added the streak counter.");
    expect(store.taskView(store.task(task?.id as string) as never).state).toBe("done");

    // A second turn refreshes the same Done post instead of adding another.
    await hooks.handle({
      hook_event_name: "UserPromptSubmit",
      session_id: "s1",
      prompt: "and tests",
    });
    await hooks.handle({
      hook_event_name: "Stop",
      session_id: "s1",
      last_assistant_message: "Tests pass.",
    });
    expect(store.feed().posts.filter((p) => p.kind === "done")).toHaveLength(1);
    expect(store.feed().posts[0]?.text).toBe("Tests pass.");
  });

  it("names tasks from the session title, or its first prompt", async () => {
    const { store, hooks } = setup();
    const dir = mkdtempSync(join(tmpdir(), "zolt-names-"));
    const line = (o: unknown) => `${JSON.stringify(o)}\n`;
    const path = join(dir, "t.jsonl");
    // A session that was already running: its first prompt is in the transcript.
    writeFileSync(
      path,
      line({ type: "user", isMeta: true, message: { content: "<command-name>/init" } }) +
        line({ type: "user", message: { content: "Build log for someone in the food log" } }) +
        line({ type: "assistant", message: { content: "On it." } }),
    );
    await hooks.handle({
      hook_event_name: "UserPromptSubmit",
      session_id: "old",
      cwd: "/repo/app",
      transcript_path: path,
      prompt: "it would be nice if:",
    });
    const id = store.session("old")?.taskId as string;
    expect(store.task(id)?.name).toBe("Build log for someone in the food log");

    // Claude Code's title wins once it exists, and follows a rename there.
    appendFileSync(path, line({ type: "custom-title", customTitle: "Log for someone feature" }));
    await hooks.handle({ hook_event_name: "Stop", session_id: "old", transcript_path: path });
    expect(store.task(id)?.name).toBe("Log for someone feature");
    appendFileSync(path, line({ type: "custom-title", customTitle: "Log for a friend" }));
    await hooks.handle({ hook_event_name: "Stop", session_id: "old", transcript_path: path });
    expect(store.task(id)?.name).toBe("Log for a friend");

    // A name you give it in Zoltbot stays.
    store.updateTask(id, { name: "Family logging" });
    appendFileSync(path, line({ type: "custom-title", customTitle: "Something else" }));
    await hooks.handle({ hook_event_name: "Stop", session_id: "old", transcript_path: path });
    expect(store.task(id)?.name).toBe("Family logging");
  });

  it("hands your replies to the agent when it tries to stop", async () => {
    const { store, hooks } = setup();
    await hooks.handle({ hook_event_name: "SessionStart", session_id: "s2", cwd: "/repo/app" });
    const taskId = store.session("s2")?.taskId as string;
    store.addReply({ taskId, from: "you", text: "Use the blue button" });
    const out = await hooks.handle({ hook_event_name: "Stop", session_id: "s2" });
    expect(out?.decision).toBe("block");
    expect(out?.reason).toContain("Use the blue button");
    expect(store.pendingReplies(taskId)).toHaveLength(0);
    const again = await hooks.handle({
      hook_event_name: "Stop",
      session_id: "s2",
      stop_hook_active: true,
    });
    expect(again).toBeNull();
  });

  it("posts permission prompts as blocked, once", async () => {
    const { store, hooks } = setup();
    const msg = "Claude needs your permission to use Bash";
    await hooks.handle({
      hook_event_name: "Notification",
      session_id: "s3",
      cwd: "/repo/app",
      message: msg,
    });
    await hooks.handle({ hook_event_name: "Notification", session_id: "s3", message: msg });
    await hooks.handle({
      hook_event_name: "Notification",
      session_id: "s3",
      message: "Claude is waiting for your input",
    });
    const feed = store.feed();
    expect(feed.needs).toHaveLength(1);
    expect(feed.needs[0]?.kind).toBe("blocked");
    expect(feed.needsCount).toBe(1);
  });

  it("uses your folder rules before the git root", async () => {
    const { store, hooks, zolt } = setup();
    await hooks.handle({ hook_event_name: "SessionStart", session_id: "a", cwd: "/repo/app" });
    const taskId = store.session("a")?.taskId as string;
    const marketing = store.createProject("Marketing", null);
    zolt.moveTask(taskId, marketing.id);
    expect(store.rules()[0]?.text).toContain("Marketing");
    await hooks.handle({ hook_event_name: "SessionStart", session_id: "b", cwd: "/repo/app/web" });
    const second = store.task(store.session("b")?.taskId as string);
    expect(second?.projectId).toBe(marketing.id);
  });
});

describe("zolt", () => {
  it("names tasks with the model and asks before merging", async () => {
    let seen = "";
    const { store, zolt, hooks } = setup(async (prompt) => {
      seen = prompt;
      const id = /- (\w+): Landing page/.exec(prompt)?.[1];
      return JSON.stringify({ name: "Landing page reels", area: "Marketing", same_as: id ?? null });
    });
    const project = store.createProject("App", "/repo/app");
    const first = store.createTask({
      projectId: project.id,
      name: "Landing page",
      named: true,
      agent: "claude",
    });
    await hooks.handle({ hook_event_name: "SessionStart", session_id: "m", cwd: "/repo/app" });
    const taskId = store.session("m")?.taskId as string;
    store.updateTask(taskId, { prompt: "make reels for the landing page" });
    await zolt.classify(taskId);
    expect(seen).toContain("make reels");
    expect(store.task(taskId)?.name).toBe("Landing page reels");
    expect(store.task(taskId)?.area).toBe("Marketing");
    const proposal = store.organize().proposals[0];
    expect(proposal?.proposal?.type).toBe("merge");
    expect(proposal?.fromTaskName).toBe("Landing page reels");
    const board = store.organize().projects.flatMap((p) => p.areas.flatMap((a) => a.tasks));
    expect(board.map((t) => t.id)).toEqual(expect.arrayContaining([first.id, taskId]));
    zolt.decide(proposal?.id as string, true);
    expect(store.task(taskId)?.id).toBe(first.id);
    expect(store.sessionsFor(first.id).map((s) => s.id)).toContain("m");
    expect(store.organize().proposals).toHaveLength(0);
  });

  it("builds a day with counts", async () => {
    const { store, hooks } = setup();
    await hooks.handle({ hook_event_name: "SessionStart", session_id: "d", cwd: "/repo/app" });
    await hooks.handle({
      hook_event_name: "Stop",
      session_id: "d",
      last_assistant_message: "Shipped.",
    });
    const day = store.today(dayKey(Date.now()));
    expect(day.counts).toEqual({ tasks: 1, done: 1, working: 0, needs: 0 });
    expect(day.projects[0]?.tasks[0]?.outcome).toBe("Shipped.");
    expect(day.summary).toBe("1 task across 1 project. 1 done.");
  });
});

describe("progress posts", () => {
  function clocked(ask: ((p: string) => Promise<string>) | null = null) {
    const clock = { now: 1_000_000 };
    const store = new Store(openDb(":memory:"), () => clock.now);
    const zolt = new Zolt(store, ask, async () => "/repo/app");
    const hooks = new Hooks(store, zolt);
    const flush = () => new Promise((r) => setTimeout(r, 0));
    const step = async (file: string) => {
      clock.now += 1000;
      await hooks.handle({
        hook_event_name: "PostToolUse",
        session_id: "s1",
        tool_name: "Edit",
        tool_input: { file_path: `/repo/app/${file}` },
      });
      await flush();
    };
    const prompt = async () => {
      await hooks.handle({
        hook_event_name: "UserPromptSubmit",
        session_id: "s1",
        cwd: "/repo/app",
        prompt: "Build the streak screen",
      });
    };
    const posts = () => store.feed({}).posts;
    return { clock, store, hooks, step, prompt, posts, flush };
  }

  it("waits for 5 minutes and 5 steps, then posts", async () => {
    const t = clocked();
    await t.prompt();
    for (const f of ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"]) await t.step(f);
    expect(t.posts()).toHaveLength(0);
    t.clock.now += PROGRESS_AFTER_MS;
    await t.step("g.ts");
    const [post] = t.posts();
    expect(post?.auto).toBe(true);
    expect(post?.kind).toBe("update");
    expect(post?.agent).toBe("claude");
    expect(post?.text).toBe("In the last 5 min: edited a.ts, b.ts, c.ts and 4 more files.");
  });

  it("needs 5 steps even after 5 minutes", async () => {
    const t = clocked();
    await t.prompt();
    t.clock.now += PROGRESS_AFTER_MS;
    for (const f of ["a.ts", "b.ts", "c.ts", "d.ts"]) await t.step(f);
    expect(t.posts()).toHaveLength(0);
  });

  it("replaces its last update unless you touched it", async () => {
    const t = clocked();
    await t.prompt();
    t.clock.now += PROGRESS_AFTER_MS;
    for (const f of ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"]) await t.step(f);
    const first = t.posts()[0];
    t.clock.now += PROGRESS_AFTER_MS;
    for (const f of ["h.ts", "i.ts", "j.ts", "k.ts", "l.ts"]) await t.step(f);
    expect(t.posts()).toHaveLength(1);
    expect(t.posts()[0]?.id).toBe(first?.id);
    expect(t.posts()[0]?.text).toContain("h.ts");

    t.store.like(first?.id ?? "", true);
    t.clock.now += PROGRESS_AFTER_MS;
    for (const f of ["m.ts", "n.ts", "o.ts", "p.ts", "q.ts"]) await t.step(f);
    expect(t.posts()).toHaveLength(2);
    expect(t.posts().find((p) => p.id === first?.id)?.liked).toBe(true);
  });

  it("turns the untouched update into the Done post", async () => {
    const t = clocked();
    await t.prompt();
    t.clock.now += PROGRESS_AFTER_MS;
    for (const f of ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"]) await t.step(f);
    await t.hooks.handle({
      hook_event_name: "Stop",
      session_id: "s1",
      last_assistant_message: "The streak screen is done.",
    });
    const posts = t.posts();
    expect(posts).toHaveLength(1);
    expect(posts[0]?.kind).toBe("done");
    expect(posts[0]?.auto).toBe(false);
    expect(posts[0]?.text).toBe("The streak screen is done.");
  });

  it("posts nothing when the setting is off", async () => {
    const t = clocked();
    t.store.setSettings({ progressPosts: false });
    await t.prompt();
    t.clock.now += PROGRESS_AFTER_MS;
    for (const f of ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"]) await t.step(f);
    expect(t.posts()).toHaveLength(0);
  });

  it("asks the model when it is on", async () => {
    const asked: string[] = [];
    const t = clocked(async (p) => {
      asked.push(p);
      return p.includes("partway") ? "Built the streak screen and its tests." : "{}";
    });
    await t.prompt();
    t.clock.now += PROGRESS_AFTER_MS;
    for (const f of ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"]) await t.step(f);
    await t.flush();
    expect(asked.some((p) => p.includes("- Editing e.ts"))).toBe(true);
    expect(t.posts()[0]?.text).toBe("Built the streak screen and its tests.");
  });

  it("describes commands and reads without the model", () => {
    expect(progressText(["$ pnpm test", "$ pnpm build", "$ pnpm lint", "Editing x.ts"], 7)).toBe(
      "In the last 7 min: edited x.ts; ran pnpm test, pnpm build and 1 more command.",
    );
    expect(progressText(["Reading a.ts", "Reading b.ts"], 0)).toBe(
      "In the last 1 min: read a.ts and b.ts.",
    );
  });

  it("adds the auto column to an older database", () => {
    const dir = mkdtempSync(join(tmpdir(), "zolt-db-"));
    const path = join(dir, "zolt.db");
    const old = new DatabaseSync(path);
    old.exec(
      "CREATE TABLE posts (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, session_id TEXT, agent TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, options TEXT NOT NULL DEFAULT '[]', answer TEXT, link TEXT, proposal TEXT, liked INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)",
    );
    old.close();
    const db = openDb(path);
    const cols = db.prepare("PRAGMA table_info(posts)").all() as { name: string }[];
    expect(cols.map((c) => c.name)).toContain("auto");
    db.close();
  });
});

describe("api", () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  it("refuses requests without the token from other origins", async () => {
    const deps = setup();
    const s = await listen(deps);
    server = s.server;
    expect((await api(s.base, "/feed", undefined, "wrong")).status).toBe(403);
    const cross = await fetch(`${s.base}/tasks`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: "{}",
    });
    expect(cross.status).toBe(403);
    expect((await api(s.base, "/feed")).status).toBe(200);
  });

  it("lets an agent ask and wait for your answer", async () => {
    const deps = setup();
    const s = await listen(deps);
    server = s.server;
    const post = (await (
      await api(s.base, "/posts", {
        kind: "question",
        text: "Which hero?",
        options: ["A", { label: "B", detail: "streak" }],
        cwd: "/repo/app",
      })
    ).json()) as { id: string; options: unknown[] };
    expect(post.options).toEqual([{ label: "A" }, { label: "B", detail: "streak" }]);
    const waiting = api(s.base, `/posts/${post.id}/wait?timeout=5`).then((r) => r.json());
    await new Promise((r) => setTimeout(r, 50));
    await api(s.base, `/posts/${post.id}/answer`, { answer: "B" });
    expect(await waiting).toEqual({ answer: "B" });
    expect(deps.store.feed().needs).toHaveLength(0);
  });

  it("likes, replies and serves the inbox", async () => {
    const deps = setup();
    const s = await listen(deps);
    server = s.server;
    await deps.hooks.handle({ hook_event_name: "SessionStart", session_id: "i", cwd: "/repo/app" });
    const post = (await (
      await api(s.base, "/posts", { session: "i", text: "Draft is up" })
    ).json()) as { id: string; agent: string };
    expect(post.agent).toBe("claude");
    await api(s.base, `/posts/${post.id}/like`, { liked: true });
    await api(s.base, `/posts/${post.id}/reply`, { text: "Looks good" });
    const inbox = (await (await api(s.base, "/inbox?session=i")).json()) as {
      replies: { text: string }[];
    };
    expect(inbox.replies.map((r) => r.text)).toEqual(["Looks good"]);
    const feed = deps.store.feed();
    expect(feed.posts.find((p) => p.id === post.id)?.liked).toBe(true);
    expect(feed.posts.find((p) => p.id === post.id)?.replies[0]?.seenAt).not.toBeNull();
  });
});

describe("runner", () => {
  it("starts Claude Code for a task and posts the result", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zolt-runner-"));
    const bin = join(dir, "claude");
    const log = join(dir, "args.json");
    writeFileSync(
      bin,
      `#!/usr/bin/env node
require("fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), task: process.env.ZOLT_TASK }) + "\\n");
const out = (o) => console.log(JSON.stringify(o));
out({ type: "system", subtype: "init", session_id: "run-1" });
out({ type: "assistant", session_id: "run-1", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: "/x/notes.md" } }] } });
out({ type: "result", session_id: "run-1", is_error: false, result: "Wrote the notes." });
`,
    );
    chmodSync(bin, 0o755);
    const deps = setup(null, bin);
    const task = await deps.runner.start({ prompt: "write release notes", folder: dir });
    await new Promise<void>((resolve) => {
      const check = () => (deps.runner.isRunning(task.id) ? setTimeout(check, 20) : resolve());
      check();
    });
    const detail = deps.store.taskDetail(task.id);
    expect(detail?.posts.map((p) => p.kind)).toEqual(["you", "done"]);
    expect(detail?.posts[1]?.text).toBe("Wrote the notes.");
    expect(detail?.task.sessions[0]?.byRunner).toBe(true);
    const call = JSON.parse(readFileSync(log, "utf8").split("\n")[0] as string);
    expect(call.task).toBe(task.id);
    expect(call.args).toContain("-n");
    expect(call.args.at(-1)).toBe("write release notes");

    // A reply resumes the same session.
    deps.store.addReply({ taskId: task.id, from: "you", text: "Add a date" });
    expect(deps.runner.reply(task.id)).toBe(true);
    await new Promise<void>((resolve) => {
      const check = () => (deps.runner.isRunning(task.id) ? setTimeout(check, 20) : resolve());
      check();
    });
    const second = JSON.parse(readFileSync(log, "utf8").split("\n")[1] as string);
    expect(second.args).toEqual(expect.arrayContaining(["--resume", "run-1", "Add a date"]));
  });
});

describe("connect", () => {
  it("adds hooks once and keeps the ones you had", () => {
    const mine = { hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } };
    const once = withHooks(mine, "/z/bin/zolt.mjs hook");
    const twice = withHooks(once, "/z/bin/zolt.mjs hook") as { hooks: Record<string, unknown[]> };
    expect(twice.hooks.Stop).toHaveLength(2);
    expect(twice.hooks.PostToolUse).toHaveLength(1);
    expect(Object.keys(twice.hooks)).toContain("SessionStart");
  });

  it("adds Codex hooks in the Claude Code format with its own events", () => {
    const merged = withHooks({}, "/z/bin/zolt.mjs hook --agent codex", CODEX_EVENTS) as {
      hooks: Record<string, { hooks: { command: string }[] }[]>;
    };
    expect(Object.keys(merged.hooks)).toEqual([...CODEX_EVENTS]);
    expect(merged.hooks.PermissionRequest?.[0]?.hooks[0]?.command).toContain("--agent codex");
  });

  it("adds Cursor hooks once and keeps yours and the version", () => {
    const mine = { version: 1, hooks: { stop: [{ command: "./notify.sh" }] } };
    const cmd = "/z/bin/zolt.mjs hook --agent cursor";
    const twice = withCursorHooks(withCursorHooks(mine, cmd), cmd) as {
      version: number;
      hooks: Record<string, { command: string }[]>;
    };
    expect(twice.version).toBe(1);
    expect(twice.hooks.stop?.map((h) => h.command)).toEqual(["./notify.sh", cmd]);
    expect(twice.hooks.beforeSubmitPrompt).toEqual([{ command: cmd, timeout: 10 }]);
  });

  it("adds Antigravity hooks as their own group and keeps other groups", () => {
    const mine = { other: { Stop: [{ type: "command", command: "say done" }] } };
    const cmd = "/z/bin/zolt.mjs hook --agent antigravity";
    const twice = withAntigravityHooks(withAntigravityHooks(mine, cmd), cmd) as Record<
      string,
      Record<string, unknown[]>
    >;
    expect(twice.other).toEqual(mine.other);
    const ours = twice[ANTIGRAVITY_GROUP] as Record<string, unknown[]>;
    expect(Object.keys(ours)).toEqual([
      "enabled",
      "SessionStart",
      "PreInvocation",
      "PostToolUse",
      "Stop",
    ]);
    expect(ours.Stop).toEqual([{ type: "command", command: `${cmd} --event Stop`, timeout: 10 }]);
    expect(ours.PostToolUse?.[0]).toMatchObject({ matcher: "*" });
  });

  it("installs into a copy of the file and keeps the first backup", () => {
    const home = mkdtempSync(join(tmpdir(), "zolt-home-"));
    expect(isInstalled("cursor", home)).toBe(false);
    const first = install("cursor", "/z/bin/zolt.mjs", home);
    expect(first.backup).toBeNull();
    expect(isInstalled("cursor", home)).toBe(true);

    const file = join(home, ".codex", "hooks.json");
    const mine = { hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } };
    install("claude", "/z/bin/zolt.mjs", home);
    mkdirSync(join(home, ".codex"));
    writeFileSync(file, JSON.stringify(mine));
    const one = install("codex", "/Users/you/My Apps/zolt.mjs", home);
    install("codex", "/Users/you/My Apps/zolt.mjs", home);
    expect(JSON.parse(readFileSync(one.backup as string, "utf8"))).toEqual(mine);
    const now = JSON.parse(readFileSync(file, "utf8")) as {
      hooks: Record<string, { hooks: { command: string }[] }[]>;
    };
    expect(now.hooks.Stop?.map((e) => e.hooks[0]?.command)).toEqual([
      "say done",
      "'/Users/you/My Apps/zolt.mjs' hook --agent codex",
    ]);
    expect(isInstalled("codex", home)).toBe(true);

    install("grok", "/z/bin/zolt.mjs", home);
    const grok = JSON.parse(readFileSync(join(home, ".grok", "hooks", "zoltbot.json"), "utf8"));
    expect(grok.hooks.Stop[0].hooks[0].command).toBe("/z/bin/zolt.mjs hook --agent grok");
  });
});

describe("other agents", () => {
  it("maps Codex hooks, including permission requests and apply_patch", async () => {
    const { store, hooks } = setup();
    const send = async (raw: Record<string, unknown>) => {
      const input = toHookInput("codex", { session_id: "cx", cwd: "/repo/app", ...raw });
      const out = input ? await hooks.handle(input) : null;
      return toAgentOutput("codex", raw, out) as Record<string, unknown>;
    };
    const start = await send({ hook_event_name: "SessionStart", source: "startup" });
    expect(JSON.stringify(start)).toContain("zolt post");
    await send({ hook_event_name: "UserPromptSubmit", prompt: "Add dark mode to settings" });
    await send({
      hook_event_name: "PostToolUse",
      tool_name: "apply_patch",
      tool_input: { command: "*** Begin Patch\n*** Update File: web/Settings.tsx\n@@" },
    });
    const task = store.live().projects[0]?.tasks[0];
    expect(task?.agent).toBe("codex");
    expect(task?.name).toBe("Add dark mode to settings");
    expect(task?.step).toBe("Editing Settings.tsx");

    await send({
      hook_event_name: "PermissionRequest",
      tool_name: "Bash",
      tool_input: { command: "rm -rf dist" },
    });
    expect(store.feed().needs[0]?.text).toBe("Codex needs your permission to use Bash");

    store.addReply({ taskId: task?.id as string, from: "you", text: "Keep the old theme too" });
    const blocked = await send({ hook_event_name: "Stop", stop_hook_active: false });
    expect(blocked.decision).toBe("block");
    expect(String(blocked.reason)).toContain("Keep the old theme too");
    await send({
      hook_event_name: "Stop",
      stop_hook_active: true,
      last_assistant_message: "Added dark mode.",
    });
    expect(store.feed().posts[0]).toMatchObject({ kind: "done", agent: "codex" });
  });

  it("maps Cursor hooks through the API and answers in Cursor's format", async () => {
    const deps = setup();
    const s = await listen(deps);
    try {
      const hook = async (raw: Record<string, unknown>) =>
        (await (
          await api(s.base, "/hook", {
            agent: "cursor",
            conversation_id: "cu1",
            workspace_roots: ["/repo/app"],
            ...raw,
          })
        ).json()) as Record<string, unknown>;

      const start = await hook({ hook_event_name: "sessionStart" });
      expect(String(start.additional_context)).toContain("zolt post");
      expect(
        await hook({ hook_event_name: "beforeSubmitPrompt", prompt: "Fix the flaky login test" }),
      ).toEqual({
        continue: true,
      });
      await hook({
        hook_event_name: "postToolUse",
        tool_name: "Shell",
        tool_input: { command: "pnpm test login" },
      });
      const task = deps.store.live().projects[0]?.tasks[0];
      expect(task).toMatchObject({ agent: "cursor", step: "$ pnpm test login" });

      deps.store.addReply({ taskId: task?.id as string, from: "you", text: "Run it 10 times" });
      const stop = await hook({ hook_event_name: "stop", status: "completed", loop_count: 0 });
      expect(String(stop.followup_message)).toContain("Run it 10 times");

      await hook({
        hook_event_name: "afterAgentResponse",
        text: "The test passes 10 times in a row.",
      });
      expect(await hook({ hook_event_name: "stop", status: "completed", loop_count: 1 })).toEqual(
        {},
      );
      expect(deps.store.feed().posts[0]).toMatchObject({
        kind: "done",
        agent: "cursor",
        text: "The test passes 10 times in a row.",
      });
    } finally {
      s.server.close();
    }
  });

  it("does not post Done for an aborted Cursor turn", async () => {
    const { store, hooks } = setup();
    for (const raw of [
      { hook_event_name: "beforeSubmitPrompt", prompt: "Try something" },
      { hook_event_name: "stop", status: "aborted", loop_count: 0 },
    ]) {
      const input = toHookInput("cursor", {
        conversation_id: "cu2",
        workspace_roots: ["/repo/app"],
        ...raw,
      });
      if (input) await hooks.handle(input);
    }
    expect(store.feed().posts).toHaveLength(0);
    expect(store.session("cu2")?.status).toBe("stopped");
  });

  it("maps Antigravity hooks and reads its transcript for Done", async () => {
    const { store, hooks } = setup();
    const dir = mkdtempSync(join(tmpdir(), "zolt-agy-"));
    const transcript = join(dir, "transcript_full.jsonl");
    writeFileSync(
      transcript,
      [
        { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "Add a footer" },
        {
          step_index: 1,
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          content: "Added the footer.\n\nIt links to the docs.",
        },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n"),
    );
    const send = async (raw: Record<string, unknown>) => {
      const full = {
        conversationId: "ag1",
        cwd: "/repo/app",
        workspacePaths: ["/repo/app"],
        transcriptPath: transcript,
        ...raw,
      };
      const input = toHookInput("antigravity", full);
      const out = input ? await hooks.handle(input) : null;
      return toAgentOutput("antigravity", full, out) as Record<string, unknown>;
    };
    const start = await send({ hookEventName: "SessionStart" });
    expect(JSON.stringify(start.injectSteps)).toContain("zolt post");
    await send({
      hookEventName: "PreInvocation",
      invocationNum: 0,
      lastUserInput: "Add a footer to the site",
    });
    await send({ hookEventName: "PreInvocation", invocationNum: 1, lastUserInput: "ignored" });
    await send({
      hookEventName: "PostToolUse",
      toolCall: { name: "run_command", args: { CommandLine: "pnpm build" }, id: "c1" },
    });
    const task = store.live().projects[0]?.tasks[0];
    expect(task).toMatchObject({
      agent: "antigravity",
      name: "Add a footer to the site",
      step: "$ pnpm build",
    });

    store.addReply({ taskId: task?.id as string, from: "you", text: "Make it dark" });
    const cont = await send({ hookEventName: "Stop", fullyIdle: true, continuationActive: false });
    expect(cont).toMatchObject({ decision: "continue" });
    expect(String(cont.reason)).toContain("Make it dark");
    await send({ hookEventName: "Stop", fullyIdle: true, continuationActive: true });
    expect(store.feed().posts[0]).toMatchObject({ kind: "done", text: "Added the footer." });
  });

  it("delivers Antigravity replies with the next prompt", async () => {
    const { store, hooks } = setup();
    const send = async (raw: Record<string, unknown>) => {
      const full = { conversationId: "ag2", cwd: "/repo/app", ...raw };
      const input = toHookInput("antigravity", full);
      const out = input ? await hooks.handle(input) : null;
      return toAgentOutput("antigravity", full, out) as Record<string, unknown>;
    };
    await send({ hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: "Add a footer" });
    const taskId = store.session("ag2")?.taskId as string;
    store.addReply({ taskId, from: "you", text: "Use the brand blue" });
    const next = await send({
      hookEventName: "PreInvocation",
      invocationNum: 0,
      lastUserInput: "go",
    });
    expect(JSON.stringify(next.injectSteps)).toContain("Use the brand blue");
  });

  it("maps Grok Build hooks in either spelling and keeps replies for the inbox", async () => {
    const { store, hooks } = setup();
    const send = async (raw: Record<string, unknown>) => {
      const input = toHookInput("grok", raw);
      const out = input ? await hooks.handle(input) : null;
      return toAgentOutput("grok", raw, out);
    };
    expect(
      await send({ hookEventName: "SessionStart", sessionId: "gk", workspaceRoot: "/repo/app" }),
    ).toEqual({});
    await send({
      hook_event_name: "UserPromptSubmit",
      session_id: "gk",
      prompt: "Speed up the build",
    });
    await send({
      hookEventName: "PostToolUse",
      sessionId: "gk",
      toolName: "Bash",
      toolInput: { command: "pnpm build" },
    });
    const task = store.live().projects[0]?.tasks[0];
    expect(task).toMatchObject({ agent: "grok", name: "Speed up the build", step: "$ pnpm build" });

    store.addReply({ taskId: task?.id as string, from: "you", text: "Try esbuild" });
    expect(
      await send({
        hookEventName: "Stop",
        sessionId: "gk",
        lastAssistantMessage: "Build is 2x faster.",
      }),
    ).toEqual({});
    expect(store.pendingReplies(task?.id as string)).toHaveLength(1);
    expect(store.feed().posts[0]).toMatchObject({
      kind: "done",
      agent: "grok",
      text: "Build is 2x faster.",
    });
  });

  it("files `zolt post` and `zolt inbox` under the running session in that folder", async () => {
    const deps = setup();
    const s = await listen(deps);
    try {
      await api(s.base, "/hook", {
        agent: "codex",
        hook_event_name: "SessionStart",
        session_id: "cx9",
        cwd: "/repo/app",
      });
      const post = (await (
        await api(s.base, "/posts", { text: "Halfway there", cwd: "/repo/app/web" })
      ).json()) as { taskId: string; agent: string; sessionId: string };
      expect(post).toMatchObject({ agent: "codex", sessionId: "cx9" });
      expect(post.taskId).toBe(deps.store.session("cx9")?.taskId);
      deps.store.addReply({ taskId: post.taskId, from: "you", text: "Nice" });
      const inbox = (await (await api(s.base, "/inbox?cwd=%2Frepo%2Fapp")).json()) as {
        replies: { text: string }[];
      };
      expect(inbox.replies.map((r) => r.text)).toEqual(["Nice"]);
      const other = (await (
        await api(s.base, "/posts", { text: "Elsewhere", cwd: "/repo/application" })
      ).json()) as { taskId: string };
      expect(other.taskId).not.toBe(post.taskId);
    } finally {
      s.server.close();
    }
  });
});
