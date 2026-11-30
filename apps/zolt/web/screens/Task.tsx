import { type FormEvent, useState } from "react";
import type { Project, TaskDetail } from "../../src/types.js";
import { api, useData } from "../api.js";
import { AGENT_NAMES, clock, Empty, Post, StateChip } from "../components.js";

export function Task({ id }: { id: string }) {
  const { data, error } = useData<TaskDetail>(`/tasks/${id}`);
  const { data: projects } = useData<Project[]>("/projects", 120_000);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [fail, setFail] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");

  if (error) return <Empty title="Task not found">{error}</Empty>;
  if (!data) return null;
  const { task, posts, merged } = data;
  const last = posts.at(-1);

  const run = (p: Promise<unknown>, ok?: string) =>
    p.then(
      () => {
        setFail(null);
        if (ok) setNote(ok);
      },
      (e: Error) => setFail(e.message),
    );

  const send = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    const path = last ? `/posts/${last.id}/reply` : `/tasks/${task.id}/reply`;
    void run(api(path, { text }).then(() => setDraft("")));
  };

  const rename = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim())
      void run(api(`/tasks/${task.id}`, { name: name.trim() }).then(() => setEditing(false)));
  };

  return (
    <div className="task-layout">
      <main style={{ minWidth: 0 }}>
        <div className="task-title">
          {editing ? (
            <form className="row" onSubmit={rename}>
              <input
                className="field"
                aria-label="Task name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button className="btn" type="submit">
                Save
              </button>
              <button className="ghost" type="button" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </form>
          ) : (
            <h1>{task.name}</h1>
          )}
          <span className="muted">
            <a className="where" href={`#/p/${task.projectId}`}>
              {task.projectName}
            </a>
            {task.area ? ` · ${task.area}` : ""} · {AGENT_NAMES[task.agent] ?? "Agent"}
          </span>
        </div>
        <div className="task-actions" style={{ marginBottom: 16 }}>
          {task.sessions.length > 0 && (
            <button
              type="button"
              className="btn"
              onClick={() =>
                void run(
                  api(`/tasks/${task.id}/open`, {}),
                  "Opened in the Claude app on this Mac. Replies here still reach it.",
                )
              }
            >
              Open in Claude Code
            </button>
          )}
          {task.state === "done" ? (
            <button
              type="button"
              className="ghost"
              onClick={() => void run(api(`/tasks/${task.id}/done`, { done: false }))}
            >
              Reopen
            </button>
          ) : (
            <button
              type="button"
              className="ghost"
              onClick={() => void run(api(`/tasks/${task.id}/done`, { done: true }))}
            >
              Mark done
            </button>
          )}
          {task.state === "working" &&
            task.sessions.some((s) => s.byRunner && s.status === "running") && (
              <button
                type="button"
                className="ghost"
                onClick={() => void run(api(`/tasks/${task.id}/stop`, {}))}
              >
                Stop
              </button>
            )}
          {!editing && (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setName(task.name);
                setEditing(true);
              }}
            >
              Rename
            </button>
          )}
        </div>
        {note && (
          <output className="small muted" style={{ display: "block", marginBottom: 12 }}>
            {note}
          </output>
        )}
        {fail && <p className="error">{fail}</p>}

        <div className="timeline">
          {posts.length === 0 && (
            <Empty title="No posts yet">Posts from this task show up here.</Empty>
          )}
          {posts.map((p) => (
            <Post key={p.id} post={p} showTask={false} />
          ))}
        </div>
        <form className="composer" onSubmit={send}>
          <input
            className="field"
            aria-label="Reply to this task"
            placeholder={`Reply to ${AGENT_NAMES[task.agent] ?? "the agent"}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button className="btn" type="submit" disabled={!draft.trim()}>
            Send
          </button>
        </form>
      </main>

      <aside className="facts" aria-label="About this task">
        <div className="panel">
          <dl>
            <dt>Status</dt>
            <dd>
              <StateChip state={task.state} />
            </dd>
            {task.folder && (
              <>
                <dt>Folder</dt>
                <dd className="mono">{task.folder.replace(/^\/Users\/[^/]+/, "~")}</dd>
              </>
            )}
            <dt>Started</dt>
            <dd>
              {new Date(task.createdAt).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
              })}
              , {clock(task.createdAt)}
            </dd>
            {task.step && (
              <>
                <dt>Now</dt>
                <dd className="mono">{task.step}</dd>
              </>
            )}
          </dl>
        </div>
        <div className="panel">
          <h2 style={{ fontSize: 13 }}>Filed under</h2>
          <label className="small muted" htmlFor="move">
            Project
          </label>
          <select
            id="move"
            className="field"
            value={task.projectId}
            onChange={(e) =>
              void run(
                api(`/tasks/${task.id}`, { projectId: e.target.value }),
                "Moved. Zolt will file this folder there from now on.",
              )
            }
          >
            {(projects ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <label className="small muted" htmlFor="area">
            Area
          </label>
          <input
            id="area"
            className="field"
            defaultValue={task.area ?? ""}
            key={task.area ?? ""}
            placeholder="App, Marketing…"
            onBlur={(e) => {
              if ((e.target.value.trim() || null) !== task.area)
                void run(api(`/tasks/${task.id}`, { area: e.target.value }));
            }}
          />
        </div>
        {(task.sessions.length > 0 || merged.length > 0) && (
          <div className="panel">
            <h2 style={{ fontSize: 13 }}>Sessions</h2>
            {task.sessions.map((s) => (
              <div
                key={s.id}
                className="small"
                style={{ display: "flex", gap: 8, alignItems: "center" }}
              >
                <span className={`dot ${s.status === "running" ? "working" : ""}`} />
                <span className="mono">{s.id.slice(0, 8)}</span>
                <span className="muted">
                  {s.byRunner ? "started here" : AGENT_NAMES[s.agent]} · {clock(s.startedAt)}
                </span>
              </div>
            ))}
            {merged.map((m) => (
              <div key={m.id} className="small muted">
                Merged from “{m.name}”
              </div>
            ))}
          </div>
        )}
      </aside>
    </div>
  );
}
