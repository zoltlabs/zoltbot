import { useState } from "react";
import type { TaskState, TodayView } from "../../src/types.js";
import { useData } from "../api.js";
import { Avatar, Empty, StateChip } from "../components.js";

function key(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function shift(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return key(new Date(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days));
}

const FILTERS: { id: string; label: string; match: (s: TaskState) => boolean }[] = [
  { id: "all", label: "All", match: () => true },
  { id: "done", label: "Done", match: (s) => s === "done" },
  { id: "working", label: "Working", match: (s) => s === "working" },
  { id: "needs", label: "Needs you", match: (s) => s === "waiting" || s === "blocked" },
];

export function Today({ date }: { date: string | undefined }) {
  const today = key(new Date());
  const day = date ?? today;
  const { data, error } = useData<TodayView>(`/today?date=${day}`, 60_000);
  const [filter, setFilter] = useState("all");
  const match = FILTERS.find((f) => f.id === filter)?.match ?? (() => true);
  const [y, m, d] = day.split("-").map(Number);
  const label =
    day === today
      ? "Today"
      : new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1).toLocaleDateString(undefined, {
          weekday: "long",
          month: "long",
          day: "numeric",
        });

  return (
    <main className="narrow">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1>{label}</h1>
        <div className="row">
          <a className="ghost" href={`#/today/${shift(day, -1)}`} aria-label="Previous day">
            ←
          </a>
          {day !== today && (
            <a className="ghost" href={`#/today/${shift(day, 1)}`} aria-label="Next day">
              →
            </a>
          )}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {data && (
        <>
          <div className="summary">
            <Avatar agent="zolt" size={32} />
            <p style={{ margin: 0 }}>{data.summary}</p>
          </div>
          <div className="stats">
            <div className="stat">
              <b>{data.counts.tasks}</b>
              <span className="small muted">Tasks</span>
            </div>
            <div className="stat">
              <b>{data.counts.done}</b>
              <span className="small muted">Done</span>
            </div>
            <div className="stat">
              <b>{data.counts.working}</b>
              <span className="small muted">Working</span>
            </div>
            <div className="stat">
              <b style={data.counts.needs ? { color: "var(--zb-attention)" } : undefined}>
                {data.counts.needs}
              </b>
              <span className="small muted">Need you</span>
            </div>
          </div>
          {data.counts.tasks > 0 && (
            <fieldset className="row" style={{ border: 0, margin: 0, padding: 0 }}>
              <legend className="sr">Show</legend>
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={`chip${filter === f.id ? " on" : ""}`}
                  aria-pressed={filter === f.id}
                  onClick={() => setFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </fieldset>
          )}
          {data.projects.map((p) => {
            const tasks = p.tasks.filter((t) => match(t.state));
            if (!tasks.length) return null;
            return (
              <section key={p.id} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <h2>{p.name}</h2>
                <div className="card-list">
                  {tasks.map((t) => (
                    <div key={t.id} className="trow">
                      <Avatar agent={t.agent} size={24} />
                      <div style={{ minWidth: 0 }}>
                        <a href={`#/task/${t.id}`}>{t.name}</a>
                        {t.outcome && (
                          <p
                            className="small muted"
                            style={{ margin: "2px 0 0", overflowWrap: "anywhere" }}
                          >
                            {t.outcome}
                          </p>
                        )}
                      </div>
                      <StateChip state={t.state} />
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
          {data.counts.tasks === 0 && <Empty title="No agent work on this day" />}
        </>
      )}
    </main>
  );
}
