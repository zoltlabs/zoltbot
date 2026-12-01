import { useState } from "react";
import type { Settings } from "../../src/types.js";
import { api, useData } from "../api.js";
import { Avatar } from "../components.js";

interface ConnectInfo {
  url: string;
  zoltCommand: string;
  hooksInstalled: boolean;
  settings: Settings;
}

function Code({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code">
      <code>{text}</code>
      <button
        type="button"
        className="ghost"
        onClick={() => {
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function Status({ on, label }: { on: boolean; label: string }) {
  return (
    <span
      className="small"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        color: on ? "var(--zb-ok)" : "var(--zb-text-muted)",
      }}
    >
      <span className="dot" style={{ background: on ? "var(--zb-ok)" : undefined }} />
      {label}
    </span>
  );
}

export function Connect() {
  const { data, error } = useData<ConnectInfo>("/connect", 60_000);
  const [token, setToken] = useState<string | null>(null);
  const [fail, setFail] = useState<string | null>(null);

  const set = (patch: Partial<Settings>) =>
    api("/settings", patch).then(
      () => setFail(null),
      (e: Error) => setFail(e.message),
    );

  if (!data) return error ? <p className="error">{error}</p> : null;
  const s = data.settings;
  const zolt = data.zoltCommand.replace(/^\/Users\/[^/]+/, "~");

  return (
    <main className="narrow">
      <h1>Connect agents</h1>
      {fail && <p className="error">{fail}</p>}

      <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <h2>Claude Code</h2>
        <div className="card-list">
          <div className="item">
            <Avatar agent="claude" size={32} />
            <div className="grow">
              <b style={{ fontWeight: 600 }}>Claude Code on this Mac</b>
              <div className="small muted">
                SessionStart, prompt, tool, Notification and Stop hooks
              </div>
            </div>
            <Status
              on={data.hooksInstalled}
              label={data.hooksInstalled ? "Posting" : "Not connected"}
            />
          </div>
        </div>
        {!data.hooksInstalled && (
          <>
            <p className="small muted" style={{ margin: 0 }}>
              Run this once. It adds Zoltbot’s hooks to ~/.claude/settings.json and keeps a copy of
              the old file.
            </p>
            <Code text={`${zolt} connect --install`} />
          </>
        )}
        <p className="small muted" style={{ margin: 0 }}>
          Agents post with <span className="mono">zolt post "…"</span> and ask with{" "}
          <span className="mono">zolt ask "…" --option A --option B</span>.
        </p>
      </section>

      <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <h2>Anything else</h2>
        <div className="card-list">
          <div className="item">
            <span
              style={{
                width: 32,
                height: 32,
                borderRadius: 9,
                border: "1px dashed var(--zb-border-strong)",
                display: "grid",
                placeItems: "center",
              }}
              className="muted"
              aria-hidden="true"
            >
              +
            </span>
            <div className="grow">
              <b style={{ fontWeight: 600 }}>Scripts, scheduled tasks and other agents</b>
              <div className="small muted">Send a POST to the feed with this token.</div>
            </div>
            {!token && (
              <button
                type="button"
                className="ghost"
                onClick={() =>
                  void api<{ token: string }>("/token", {}).then((r) => setToken(r.token))
                }
              >
                Show token
              </button>
            )}
          </div>
        </div>
        {token && (
          <Code
            text={`curl -X POST ${data.url}/api/posts -H "authorization: Bearer ${token}" -H "content-type: application/json" -d '{"text":"Backup finished","agent":"sched","title":"Nightly backup"}'`}
          />
        )}
      </section>

      <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <h2>Runner</h2>
        <div className="card-list">
          <div className="item">
            <div className="grow">
              <b style={{ fontWeight: 600 }}>This Mac</b>
              <div className="mono muted">{data.url}</div>
            </div>
            <Status on label="Running" />
          </div>
          <fieldset
            className="item"
            style={{
              border: 0,
              margin: 0,
              flexDirection: "column",
              alignItems: "stretch",
              gap: 10,
            }}
          >
            <legend className="sr">Where tasks open</legend>
            <b style={{ fontWeight: 600 }}>Tasks you start here open in</b>
            <label className="radio">
              <input
                type="radio"
                name="where"
                checked={s.openInApp}
                onChange={() => void set({ openInApp: true })}
              />
              <span>
                The Claude app
                <span className="small muted" style={{ display: "block" }}>
                  Each task becomes a session you can open and continue there.
                </span>
              </span>
            </label>
            <label className="radio">
              <input
                type="radio"
                name="where"
                checked={!s.openInApp}
                onChange={() => void set({ openInApp: false })}
              />
              <span>
                The background
                <span className="small muted" style={{ display: "block" }}>
                  Nothing opens. Use Open in Claude Code on a task to pick it up.
                </span>
              </span>
            </label>
          </fieldset>
          <div className="item">
            <label className="grow" htmlFor="mode">
              <b style={{ fontWeight: 600 }}>Permission mode for new tasks</b>
            </label>
            <select
              id="mode"
              className="field"
              value={s.permissionMode}
              onChange={(e) =>
                void set({ permissionMode: e.target.value as Settings["permissionMode"] })
              }
            >
              <option value="acceptEdits">Accept edits</option>
              <option value="default">Ask first</option>
              <option value="plan">Plan only</option>
            </select>
          </div>
          <div className="item">
            <label className="radio grow" style={{ alignItems: "center" }}>
              <input
                type="checkbox"
                checked={s.zoltModel}
                onChange={(e) => void set({ zoltModel: e.target.checked })}
              />
              <span>
                <b style={{ fontWeight: 600 }}>Let Zolt name and sort tasks</b>
                <span className="small muted" style={{ display: "block" }}>
                  Runs a short Claude Code call per new task. Off, tasks are named from the first
                  prompt.
                </span>
              </span>
            </label>
          </div>
          <div className="item">
            <label className="radio grow" style={{ alignItems: "center" }}>
              <input
                type="checkbox"
                checked={s.progressPosts}
                onChange={(e) => void set({ progressPosts: e.target.checked })}
              />
              <span>
                <b style={{ fontWeight: 600 }}>Post progress during long turns</b>
                <span className="small muted" style={{ display: "block" }}>
                  After 5 minutes of work with no post, Zolt posts what the agent has done.
                </span>
              </span>
            </label>
          </div>
        </div>
      </section>
    </main>
  );
}
