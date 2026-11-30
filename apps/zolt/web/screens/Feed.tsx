import { type FormEvent, useEffect, useMemo, useState } from "react";
import type { Feed as FeedData, Project } from "../../src/types.js";
import { api, useData } from "../api.js";
import { Avatar, Empty, Post } from "../components.js";

function guessProject(text: string, projects: Project[]): Project | undefined {
  const t = text.toLowerCase();
  return projects
    .filter((p) => p.folder)
    .find(
      (p) =>
        t.includes(p.name.toLowerCase()) || t.includes(p.name.toLowerCase().replace(/\s+/g, "")),
    );
}

function StartBox({ projects, current }: { projects: Project[]; current?: string }) {
  const runnable = projects.filter((p) => p.folder);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string>("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const guess = guessProject(text, runnable);
  const projectId = picked || guess?.id || current || runnable[0]?.id || "other";
  const useFolder = projectId === "other";

  useEffect(() => {
    if (current) setPicked("");
  }, [current]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const task = await api<{ id: string }>("/tasks", {
        prompt: text.trim(),
        ...(useFolder ? { folder: folder.trim() } : { projectId }),
      });
      setText("");
      setError(null);
      window.location.hash = `#/task/${task.id}`;
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="start" onSubmit={submit}>
      <label htmlFor="start" className="sr">
        Start a task
      </label>
      <textarea
        id="start"
        rows={2}
        placeholder="Start a task"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit(e);
        }}
      />
      <div className="start-row">
        <span aria-hidden="true">→</span>
        <label className="sr" htmlFor="start-project">
          Project
        </label>
        <select id="start-project" value={projectId} onChange={(e) => setPicked(e.target.value)}>
          {runnable.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value="other">Another folder…</option>
        </select>
        {useFolder && (
          <input
            className="field"
            style={{ minHeight: 28, padding: "3px 8px", fontSize: 13 }}
            aria-label="Folder"
            placeholder="/Users/you/Projects/app"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          />
        )}
        <span>· new task · Claude Code</span>
        <button
          className="btn"
          type="submit"
          disabled={!text.trim() || busy || (useFolder && !folder.trim())}
          style={{ marginLeft: "auto" }}
        >
          {busy ? "Starting…" : "Start"}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

export function Feed({ filter }: { filter: string | undefined }) {
  const project = filter && filter !== "needs" ? filter : undefined;
  const { data, error } = useData<FeedData>(`/feed${project ? `?project=${project}` : ""}`);
  const projects = useMemo(() => data?.projects ?? [], [data]);

  return (
    <div className="page feed-layout">
      <nav className="side" aria-label="Projects">
        <a className="nav" href="#/" aria-current={!filter ? "page" : undefined}>
          <span className="name">Everything</span>
        </a>
        <a className="nav" href="#/needs" aria-current={filter === "needs" ? "page" : undefined}>
          <span className="name">Needs you</span>
          {data?.needsCount ? <span className="count attn">{data.needsCount}</span> : null}
        </a>
        {projects.length > 0 && <div className="side-label">Projects</div>}
        {projects.map((p) => (
          <a
            key={p.id}
            className="nav"
            href={`#/p/${p.id}`}
            aria-current={project === p.id ? "page" : undefined}
          >
            <span className={`dot ${p.state === "idle" ? "" : p.state}`} />
            <span className="name">{p.name}</span>
            {p.count ? <span className="count attn">{p.count}</span> : null}
          </a>
        ))}
        <a
          className="nav hide-sm"
          href="#/organize"
          style={{ marginTop: 8, color: "var(--zb-text-muted)" }}
        >
          Organize
        </a>
      </nav>

      <main className="feed-main">
        {filter !== "needs" && (
          <StartBox projects={projects} {...(project ? { current: project } : {})} />
        )}
        {error && (
          <p className="error" style={{ padding: "0 20px" }}>
            {error}
          </p>
        )}
        {data && data.needs.length > 0 && (
          <section className="needs" aria-label="Needs you">
            <h2>Needs you</h2>
            {data.needs.map((p) => (
              <Post key={p.id} post={p} />
            ))}
          </section>
        )}
        {data && filter !== "needs" && data.posts.map((p) => <Post key={p.id} post={p} />)}
        {data && filter === "needs" && data.needs.length === 0 && (
          <Empty title="Nothing needs you">Questions and blocked tasks show up here.</Empty>
        )}
        {data && filter !== "needs" && data.posts.length === 0 && data.needs.length === 0 && (
          <Empty title="No posts yet">
            Connect Claude Code on the <a href="#/connect">Connect</a> page, or start a task above.
          </Empty>
        )}
      </main>

      <aside className="rail" aria-label="Working now">
        <h2>Working now</h2>
        {data?.working.length === 0 && (
          <p className="small muted" style={{ padding: "0 8px", margin: 0 }}>
            Nothing running.
          </p>
        )}
        {data?.working.map((t) => (
          <a key={t.id} className="rrow" href={`#/task/${t.id}`}>
            <Avatar agent={t.agent} size={24} />
            <span style={{ minWidth: 0 }}>
              <b>
                <span className="dot working" />
                <span className="ellipsis">{t.name}</span>
              </b>
              <span className="mono muted ellipsis">{t.step ?? t.projectName}</span>
            </span>
          </a>
        ))}
      </aside>
    </div>
  );
}
