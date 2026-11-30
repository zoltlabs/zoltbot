import { type FormEvent, useState } from "react";
import type { OrganizeView, Project } from "../../src/types.js";
import { api, useData } from "../api.js";
import { Empty, Post } from "../components.js";

export function Organize() {
  const { data, error } = useData<OrganizeView>("/organize");
  const { data: projects } = useData<Project[]>("/projects", 120_000);
  const [folder, setFolder] = useState("");
  const [projectId, setProjectId] = useState("");
  const [fail, setFail] = useState<string | null>(null);

  const run = (p: Promise<unknown>) =>
    p.then(
      () => setFail(null),
      (e: Error) => setFail(e.message),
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
    <main className="narrow">
      <h1>Organize</h1>
      {error && <p className="error">{error}</p>}
      {fail && <p className="error">{fail}</p>}

      <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2>Zolt suggests</h2>
          {data && data.proposals.length > 1 && (
            <button
              type="button"
              className="ghost"
              onClick={() => void run(api("/proposals/approve-all", {}))}
            >
              Approve all
            </button>
          )}
        </div>
        <div className="card-list">
          {data?.proposals.length === 0 && (
            <Empty title="Nothing to decide">
              Zolt asks here before it merges tasks or adds projects.
            </Empty>
          )}
          {data?.proposals.map((p) => (
            <Post key={p.id} post={p} />
          ))}
        </div>
      </section>

      <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <h2>Last 24 hours</h2>
        {data?.projects.length === 0 && (
          <div className="card-list">
            <Empty title="No tasks in the last 24 hours" />
          </div>
        )}
        {data?.projects.map((p) => (
          <div key={p.id} className="card-list">
            <div className="item">
              <div className="grow">
                <b style={{ fontWeight: 600 }}>{p.name}</b>
                {p.folder && (
                  <div className="mono muted">{p.folder.replace(/^\/Users\/[^/]+/, "~")}</div>
                )}
              </div>
            </div>
            {p.areas.map((a) => (
              <div key={a.area ?? "none"} className="area">
                <span className="small muted">{a.area ?? "No area"}</span>
                <div className="row">
                  {a.tasks.map((t) => (
                    <a key={t.id} className="tchip" href={`#/task/${t.id}`}>
                      <span className={`dot ${t.state === "idle" ? "" : t.state}`} />
                      {t.name}
                    </a>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ))}
      </section>

      <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <h2>Rules Zolt follows</h2>
        <div className="card-list">
          {data?.rules.map((r) => (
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
    </main>
  );
}
