import type { LiveView } from "../../src/types.js";
import { useData } from "../api.js";
import { Avatar, Bars, Empty, StateChip, since, timeAgo } from "../components.js";

export function Live() {
  const { data, error } = useData<LiveView>("/live", 15_000);
  return (
    <main className="live">
      <div className="live-head">
        <h1>Live</h1>
        {data && (
          <span className="muted">
            {data.working} working
            {data.needs ? (
              <>
                {" · "}
                <span style={{ color: "var(--zb-attention)" }}>{data.needs} need you</span>
              </>
            ) : null}
          </span>
        )}
      </div>
      {error && <p className="error">{error}</p>}
      {data?.projects.length === 0 && (
        <Empty title="No agents in the last 12 hours">Sessions show up here while they work.</Empty>
      )}
      {data?.projects.map((p) => (
        <section key={p.id} aria-label={p.name}>
          <h2>{p.name}</h2>
          <div className="cards">
            {p.tasks.map((t) => (
              <a key={t.id} className={`card ${t.state}`} href={`#/task/${t.id}`}>
                <div className="card-head">
                  <Avatar agent={t.agent} size={28} />
                  <span className={`dot ${t.state === "idle" ? "" : t.state}`} aria-hidden="true" />
                  <b>{t.name}</b>
                  <span style={{ marginLeft: "auto" }}>
                    {t.state === "working" ? (
                      <span className="time">{timeAgo(t.updatedAt)}</span>
                    ) : (
                      <StateChip state={t.state} />
                    )}
                  </span>
                </div>
                <div className="mono step ellipsis">
                  {t.state === "working" ? (
                    <>
                      {t.step ?? "Working"}
                      <span className="cursor" aria-hidden="true" />
                    </>
                  ) : t.state === "done" ? (
                    `Finished ${since(t.updatedAt)}`
                  ) : (
                    `Last active ${since(t.updatedAt)}`
                  )}
                </div>
                <Bars bars={t.bars} quiet={t.state !== "working"} />
              </a>
            ))}
          </div>
        </section>
      ))}
    </main>
  );
}
