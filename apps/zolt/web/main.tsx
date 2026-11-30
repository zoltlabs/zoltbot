import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Feed as FeedData } from "../src/types.js";
import { useData, useRoute } from "./api.js";
import { Connect } from "./screens/Connect.js";
import { Feed } from "./screens/Feed.js";
import { Live } from "./screens/Live.js";
import { Organize } from "./screens/Organize.js";
import { Task } from "./screens/Task.js";
import { Today } from "./screens/Today.js";
import "./styles.css";

const TABS = [
  { id: "feed", label: "Feed", href: "#/" },
  { id: "live", label: "Live", href: "#/live" },
  { id: "organize", label: "Organize", href: "#/organize" },
  { id: "today", label: "Today", href: "#/today" },
];

function App() {
  const route = useRoute();
  const [head, arg] = route;
  const tab = !head || head === "p" || head === "needs" ? "feed" : head;
  const { data: feed } = useData<FeedData>("/feed?limit=1", 60_000);
  const needs = feed?.needsCount ?? 0;
  const working = feed?.working.length ?? 0;

  let screen: React.ReactNode;
  if (head === "live") screen = <Live />;
  else if (head === "task" && arg) screen = <Task id={arg} />;
  else if (head === "organize") screen = <Organize />;
  else if (head === "today") screen = <Today date={arg} />;
  else if (head === "connect") screen = <Connect />;
  else screen = <Feed filter={head === "p" ? arg : head === "needs" ? "needs" : undefined} />;

  return (
    <>
      <header className="top">
        <a className="brand" href="#/">
          <span
            aria-hidden="true"
            style={{
              width: 20,
              height: 20,
              borderRadius: 6,
              background: "var(--zb-accent)",
              display: "inline-block",
            }}
          />
          Zoltbot
        </a>
        <nav className="tabs" aria-label="Views">
          {TABS.map((t) => (
            <a key={t.id} href={t.href} aria-current={tab === t.id ? "page" : undefined}>
              {t.label}
              {t.id === "feed" && needs > 0 && (
                <span className="badge">
                  {needs}
                  <span className="sr"> need you</span>
                </span>
              )}
              {t.id === "live" && working > 0 && (
                <>
                  <span className="dot working" aria-hidden="true" />
                  <span className="sr">{working} working</span>
                </>
              )}
            </a>
          ))}
        </nav>
        <div className="top-end">
          <a
            className="chip"
            href="#/connect"
            aria-current={head === "connect" ? "page" : undefined}
          >
            <span className="dot" style={{ background: "var(--zb-ok)" }} />
            <span className="runner-label">Runner on this Mac</span>
          </a>
        </div>
      </header>
      {screen}
    </>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
