import { type FormEvent, useState } from "react";
import antigravitySvg from "../../../packages/tokens/logos/antigravity.svg?raw";
import claudeSvg from "../../../packages/tokens/logos/claude.svg?raw";
import cursorSvg from "../../../packages/tokens/logos/cursor.svg?raw";
import grokSvg from "../../../packages/tokens/logos/grok.svg?raw";
import openaiSvg from "../../../packages/tokens/logos/openai.svg?raw";
import type { AgentKind, FeedPost, PostKind, TaskState } from "../src/types.js";
import { api } from "./api.js";

export const AGENT_NAMES: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  grok: "Grok",
  antigravity: "Antigravity",
  zolt: "Zolt",
  sched: "Scheduled",
  you: "You",
  other: "Agent",
};

const BOLT =
  '<svg viewBox="0 0 24 24"><path d="M13.5 2 5 13.5h6L9.5 22 19 9.5h-6.2L13.5 2z"/></svg>';
const CLOCK =
  '<svg viewBox="0 0 24 24" style="fill:none;stroke:currentColor;stroke-width:2"><circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/></svg>';

const LOOKS: Record<string, { bg: string; color: string; svg?: string; letter?: string }> = {
  claude: { bg: "#262019", color: "var(--zb-provider-claude)", svg: claudeSvg },
  codex: { bg: "#000", color: "#fff", svg: openaiSvg },
  cursor: { bg: "#18181b", color: "#fff", svg: cursorSvg },
  grok: { bg: "#000", color: "#fff", svg: grokSvg },
  antigravity: { bg: "#1f1f24", color: "#fff", svg: antigravitySvg },
  zolt: { bg: "var(--zb-accent)", color: "#fff", svg: BOLT },
  sched: { bg: "#1b7891", color: "#fff", svg: CLOCK },
  you: { bg: "#45454c", color: "#fff", letter: "Y" },
  other: { bg: "#646e7a", color: "#fff", letter: "A" },
};

export function Avatar({ agent, size = 36 }: { agent: AgentKind | string; size?: number }) {
  const look = LOOKS[agent] ?? (LOOKS.other as (typeof LOOKS)[string]);
  const style = {
    width: size,
    height: size,
    borderRadius: Math.round(size * 0.28),
    background: look.bg,
    color: look.color,
    fontSize: Math.round(size * 0.38),
  };
  const label = AGENT_NAMES[agent] ?? "Agent";
  if (!look.svg) {
    return (
      <span className="avatar" role="img" aria-label={label} style={style}>
        {look.letter}
      </span>
    );
  }
  return (
    <span
      className="avatar"
      role="img"
      aria-label={label}
      style={style}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: bundled logo files, not user content
      dangerouslySetInnerHTML={{ __html: look.svg }}
    />
  );
}

export function timeAgo(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return "now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86_400) return `${Math.round(s / 3600)}h`;
  const d = new Date(at);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** "just now", "5 min ago", "2 h ago", "on Nov 28". */
export function since(at: number, now = Date.now()): string {
  const t = timeAgo(at, now);
  if (t === "now") return "just now";
  if (t.endsWith("m") && /^\d/.test(t)) return `${t.slice(0, -1)} min ago`;
  if (t.endsWith("h") && /^\d/.test(t)) return `${t.slice(0, -1)} h ago`;
  return `on ${t}`;
}

export function clock(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

const KIND_LABEL: Partial<Record<PostKind, string>> = {
  question: "Question",
  proposal: "Zolt asks",
  blocked: "Blocked",
  done: "Done",
  you: "You started",
};

export const STATE_LABEL: Record<TaskState, string> = {
  working: "Working",
  waiting: "Needs you",
  blocked: "Blocked",
  done: "Done",
  idle: "Idle",
};

export function StateChip({ state }: { state: TaskState }) {
  const cls = state === "blocked" ? "k-blocked" : state === "done" ? "k-done" : `k-${state}`;
  return <span className={`kind ${cls}`}>{STATE_LABEL[state]}</span>;
}

export function Bars({ bars, quiet }: { bars: number[]; quiet?: boolean }) {
  const max = Math.max(4, ...bars);
  return (
    <div className={`bars${quiet ? " quiet" : ""}`} aria-hidden="true">
      {bars.map((n, i) => {
        const height = `${Math.max(7, (n / max) * 100)}%`;
        // biome-ignore lint/suspicious/noArrayIndexKey: one slot per minute, never reordered
        return <span key={i} style={{ height, opacity: n ? 0.85 : 0.25 }} />;
      })}
    </div>
  );
}

const Heart = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    aria-hidden="true"
  >
    <path d="M8 13.5S2 10 2 5.8A3 3 0 0 1 8 4.2a3 3 0 0 1 6 1.6C14 10 8 13.5 8 13.5Z" />
  </svg>
);
const Bubble = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    aria-hidden="true"
  >
    <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
  </svg>
);
const Lines = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    aria-hidden="true"
  >
    <path d="M3 4h10M3 8h10M3 12h6" />
  </svg>
);

const OpenOut = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    aria-hidden="true"
  >
    <path d="M9 3h4v4M13 3 7.5 8.5M11 9.5V13H3V5h3.5" />
  </svg>
);

export const PROPOSAL_BUTTONS: Record<string, [string, string]> = {
  merge: ["Combine", "Keep both"],
  project: ["Make it a project", "Not now"],
  area: ["File it", "Not now"],
};

export function Post({ post, showTask = true }: { post: FeedPost; showTask?: boolean }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const name = AGENT_NAMES[post.agent] ?? "Agent";

  const act = (p: Promise<unknown>) =>
    p.then(
      () => setError(null),
      (e: Error) => setError(e.message),
    );

  const send = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    void act(api(`/posts/${post.id}/reply`, { text }).then(() => setDraft("")));
  };

  const answerable = post.kind === "question" && post.needsYou;
  const decided = post.proposal?.decision;
  const labels = PROPOSAL_BUTTONS[post.proposal?.type ?? "merge"] ?? ["Yes", "No"];
  const kindLabel = KIND_LABEL[post.kind];
  const answerReply = post.answer
    ? post.replies.find((r) => r.from === "you" && r.text === post.answer)
    : undefined;
  const replies = post.replies.filter((r) => r !== answerReply);

  return (
    <article className="post">
      <Avatar agent={post.agent} />
      <div style={{ minWidth: 0 }}>
        <div className="post-head">
          <b>{name}</b>
          {showTask && (
            <span className="where">
              <a className="where" href={`#/task/${post.taskId}`}>
                {post.taskName}
              </a>{" "}
              · {post.projectName}
            </span>
          )}
          {post.auto ? (
            <span className="kind k-progress" title={`Zolt wrote this from ${name}’s recent steps`}>
              Progress
            </span>
          ) : (
            kindLabel && <span className={`kind k-${post.kind}`}>{kindLabel}</span>
          )}
          <time
            className="time"
            dateTime={new Date(post.createdAt).toISOString()}
            title={new Date(post.createdAt).toLocaleString()}
          >
            {timeAgo(post.createdAt)}
          </time>
        </div>
        <p className="post-text">{post.text}</p>
        {post.link && (
          <div style={{ marginTop: 10 }}>
            <a className="chip" href={post.link} target="_blank" rel="noreferrer">
              {post.link.replace(/^https?:\/\//, "").slice(0, 60)}
            </a>
          </div>
        )}

        {answerable && post.options.length > 0 && (
          <div className="opts">
            {post.options.map((o) => (
              <button
                key={o.label}
                type="button"
                className="opt"
                onClick={() => void act(api(`/posts/${post.id}/answer`, { answer: o.label }))}
              >
                {o.label}
                {o.detail && <small>{o.detail}</small>}
              </button>
            ))}
          </div>
        )}
        {post.answer && (
          <p className="small muted" style={{ margin: "8px 0 0" }}>
            You chose <b style={{ color: "var(--zb-text)", fontWeight: 500 }}>{post.answer}</b>
            {answerReply && (
              <span style={{ fontSize: 12, marginLeft: 6 }}>
                {answerReply.seenAt ? "Seen" : "Sent"}
              </span>
            )}
          </p>
        )}

        {post.kind === "proposal" && decided === null && (
          <div className="row" style={{ marginTop: 10 }}>
            <button
              type="button"
              className="btn"
              onClick={() => void act(api(`/posts/${post.id}/decide`, { yes: true }))}
            >
              {labels[0]}
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() => void act(api(`/posts/${post.id}/decide`, { yes: false }))}
            >
              {labels[1]}
            </button>
          </div>
        )}
        {post.kind === "proposal" && decided && (
          <p className="small muted" style={{ margin: "8px 0 0" }}>
            {decided === "yes" ? "Done." : "Left as is."}
          </p>
        )}

        <div className="acts">
          <button
            type="button"
            className={`act${post.liked ? " on" : ""}`}
            aria-pressed={post.liked}
            onClick={() => void act(api(`/posts/${post.id}/like`, { liked: !post.liked }))}
          >
            <Heart />
            {post.liked ? "Liked" : "Like"}
          </button>
          {post.kind !== "proposal" && (
            <button
              type="button"
              className="act"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              <Bubble />
              {replies.length ? replies.length : "Reply"}
            </button>
          )}
          {post.kind === "blocked" && post.needsYou && post.sessionId && (
            <button
              type="button"
              className="act"
              onClick={() => void act(api(`/tasks/${post.taskId}/open`, {}))}
            >
              <OpenOut />
              Open in Claude Code
            </button>
          )}
          {showTask && (
            <a className="act" href={`#/task/${post.taskId}`}>
              <Lines />
              Open task
            </a>
          )}
        </div>

        {replies.length > 0 && (
          <div className="thread">
            {replies.map((r) => (
              <div className="reply" key={r.id}>
                <Avatar agent={r.from} size={24} />
                <div>
                  <b>{AGENT_NAMES[r.from] ?? "Agent"}</b>
                  {r.text}
                  {r.from === "you" && (
                    <span className="muted" style={{ fontSize: 12, marginLeft: 6 }}>
                      {r.seenAt ? "Seen" : "Sent"}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        {(open || (answerable && post.options.length === 0)) && (
          <form className="reply-form" onSubmit={send}>
            <input
              className="field"
              aria-label={`Reply to ${name}`}
              placeholder={answerable ? "Answer" : `Reply to ${name}`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button className="btn" type="submit" disabled={!draft.trim()}>
              Send
            </button>
          </form>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    </article>
  );
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="empty">
      <b>{title}</b>
      {children}
    </div>
  );
}
