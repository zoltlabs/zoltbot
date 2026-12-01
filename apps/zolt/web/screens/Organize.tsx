import { type FormEvent, useState } from "react";
import type { OrganizeView, Project } from "../../src/types.js";
import { api, useData } from "../api.js";
import { Empty, PROPOSAL_BUTTONS } from "../components.js";

type Proposal = OrganizeView["proposals"][number];
type BoardTask = OrganizeView["projects"][number]["areas"][number]["tasks"][number];

function Suggestion({ p, onError }: { p: Proposal; onError: (m: string | null) => void }) {
  const type = p.proposal?.type ?? "merge";
  const [yes, no] = PROPOSAL_BUTTONS[type] ?? ["Yes", "No"];
  const cards = type === "merge" && p.fromTaskName ? [p.fromTaskName, p.taskName] : [p.taskName];
  const text = type === "merge" ? "These look like one task. Combine them?" : p.text;
  const decide = (answer: boolean) =>
    api(`/posts/${p.id}/decide`, { yes: answer }).then(
      () => onError(null),
      (e: Error) => onError(e.message),
    );
  return (
    <div className="sug">
      {cards.map((name) => (
        <span key={name} className="bcard">
          {name}
        </span>
      ))}
      <p>{text}</p>
      <div className="row">
        <button type="button" className="btn" onClick={() => void decide(true)}>
          {yes}
        </button>
        <button type="button" className="ghost" onClick={() => void decide(false)}>
          {no}
        </button>
      </div>
    </div>
  );
}

function TaskCard({ t }: { t: BoardTask }) {
  return (
    <a className="bcard" href={`#/task/${t.id}`}>
      {t.state !== "idle" && t.state !== "done" && <span className={`dot ${t.state}`} />}
      {t.name}
    </a>
  );
}

function Rules({ data, onError }: { data: OrganizeView; onError: (m: string | null) => void }) {
  const { data: projects } = useData<Project[]>("/projects", 120_000);
  const [folder, setFolder] = useState("");
  const [projectId, setProjectId] = useState("");

  const run = (p: Promise<unknown>) =>
    p.then(
      () => onError(null),
      (e: Error) => onError(e.message),
    );

  const addRule = (e: FormEvent) => {
    e.preventDefault();
    const target = projects?.find((p) => p.id === (projectId || projects[0]?.id));
    if (!folder.trim() || !target) return;
    void run(
      api("/rules", {
        text: `Sessions in ${folder.trim()} go to ${target.name}`,
        folder: folder.trim(),
        projectId: target.id,
      }).then(() => setFolder("")),
    );
  };

  return (
    <section className="rules">
      <h2>Rules Zolt follows</h2>
      <div className="card-list">
        {data.rules.map((r) => (
          <div key={r.id} className="item">
            <span className="grow">{r.text.replace(/\/Users\/[^/]+/, "~")}</span>
            <button
              type="button"
              className="ghost"
              onClick={() => void run(api(`/rules/${r.id}/delete`, {}))}
            >
              Remove
            </button>
          </div>
        ))}
        <form className="item" onSubmit={addRule}>
          <input
            className="field"
            aria-label="Folder"
            placeholder="Folder, such as /Users/you/Projects/site"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          />
          <label className="sr" htmlFor="rule-project">
            Project
          </label>
          <select
            id="rule-project"
            className="field"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            {(projects ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button className="btn" type="submit" disabled={!folder.trim()}>
            Add rule
          </button>
        </form>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Moving a task to another project adds a rule for its folder.
      </p>
    </section>
  );
}

export function Organize() {
  const { data, error } = useData<OrganizeView>("/organize");
  const [fail, setFail] = useState<string | null>(null);

  // Each suggestion sits where the task it is about sits. A merge replaces both cards.
  const byTask = new Map<string, Proposal>();
  const hidden = new Set<string>();
  for (const p of data?.proposals ?? []) {
    if (byTask.has(p.taskId)) continue;
    byTask.set(p.taskId, p);
    if (p.proposal?.type === "merge" && p.proposal.fromTaskId) hidden.add(p.proposal.fromTaskId);
  }
  const open = data?.proposals.length ?? 0;
  const columns = [...(data?.projects ?? [])].sort(
    (a, b) => Number(b.name === "Unsorted") - Number(a.name === "Unsorted"),
  );

  return (
    <div className="organize">
      <div className="board-head">
        <h1>Organize</h1>
        <span className="muted">Last 24 hours</span>
        {open > 0 && (
          <span className="top-end">
            <span className="legend">
              <span aria-hidden="true" />
              {open === 1 ? "1 suggestion" : `${open} suggestions`}
            </span>
            {open > 1 && (
              <button
                type="button"
                className="btn"
                onClick={() =>
                  void api("/proposals/approve-all", {}).then(
                    () => setFail(null),
                    (e: Error) => setFail(e.message),
                  )
                }
              >
                Approve all
              </button>
            )}
          </span>
        )}
      </div>
      {(error || fail) && <p className="error board-pad">{error ?? fail}</p>}

      {data && columns.length === 0 && (
        <div className="board-pad">
          <div className="card-list">
            <Empty title="No tasks in the last 24 hours" />
          </div>
        </div>
      )}

      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: lets keyboard users scroll the board */}
      <section className="board" aria-label="Projects" tabIndex={0}>
        {columns.map((p) => {
          const count = p.areas.reduce((n, a) => n + a.tasks.length, 0);
          return (
            <section
              key={p.id}
              className={`bcol${p.name === "Unsorted" ? " unsorted" : ""}`}
              aria-label={p.name}
            >
              <header>
                <div className="row">
                  <h2>{p.name}</h2>
                  <span className="muted small top-end">{count}</span>
                </div>
                {p.folder && (
                  <span className="mono muted">{p.folder.replace(/^\/Users\/[^/]+/, "~")}</span>
                )}
              </header>
              {p.areas.map((a) => (
                <div key={a.area ?? "none"} className="bgroup">
                  {a.area && <h3>{a.area}</h3>}
                  {a.tasks
                    .filter((t) => !hidden.has(t.id))
                    .map((t) => {
                      const s = byTask.get(t.id);
                      return s ? (
                        <Suggestion key={t.id} p={s} onError={setFail} />
                      ) : (
                        <TaskCard key={t.id} t={t} />
                      );
                    })}
                </div>
              ))}
            </section>
          );
        })}
      </section>

      {data && (
        <div className="board-pad">
          <Rules data={data} onError={setFail} />
        </div>
      )}
    </div>
  );
}
