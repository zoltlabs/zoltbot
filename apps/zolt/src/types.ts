// Shapes shared by the server, the `zolt` command and the web app.

export type AgentKind =
  | "claude"
  | "codex"
  | "cursor"
  | "grok"
  | "antigravity"
  | "zolt"
  | "sched"
  | "you"
  | "other";

export type PostKind = "update" | "question" | "blocked" | "done" | "proposal" | "you";

export type TaskState = "working" | "waiting" | "blocked" | "done" | "idle";

export interface Option {
  label: string;
  detail?: string;
}

export interface Reply {
  id: string;
  from: "you" | AgentKind;
  text: string;
  createdAt: number;
  seenAt: number | null;
}

export interface Proposal {
  type: "merge" | "project" | "area";
  /** For merge: the task that moves into `taskId`. */
  fromTaskId?: string;
  /** For project: the project name to create for the post's task. */
  projectName?: string;
  /** For area: the area to file the post's task under. */
  area?: string;
  decision: "yes" | "no" | null;
}

export interface Post {
  id: string;
  taskId: string;
  sessionId: string | null;
  agent: AgentKind;
  kind: PostKind;
  text: string;
  options: Option[];
  answer: string | null;
  link: string | null;
  proposal: Proposal | null;
  liked: boolean;
  /** Written by Zolt from the agent's recent work, not by the agent. */
  auto: boolean;
  createdAt: number;
  replies: Reply[];
}

export interface Project {
  id: string;
  name: string;
  folder: string | null;
}

export interface Task {
  id: string;
  projectId: string;
  name: string;
  area: string | null;
  agent: AgentKind;
  prompt: string | null;
  folder: string | null;
  doneAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface Session {
  id: string;
  taskId: string;
  agent: AgentKind;
  cwd: string | null;
  title: string | null;
  status: "running" | "stopped";
  startedAt: number;
  lastAt: number;
  /** True when the runner started it, so its hooks stay quiet. */
  byRunner: boolean;
}

export interface Activity {
  sessionId: string;
  taskId: string;
  step: string;
  at: number;
}

/** A task with everything the UI needs to show it in a list. */
export interface TaskView extends Task {
  projectName: string;
  state: TaskState;
  step: string | null;
  /** Tool calls per minute over the last 20 minutes, oldest first. */
  bars: number[];
  sessions: Session[];
  postCount: number;
}

export interface FeedPost extends Post {
  taskName: string;
  projectId: string;
  projectName: string;
  needsYou: boolean;
}

export interface Feed {
  needs: FeedPost[];
  posts: FeedPost[];
  projects: (Project & {
    count: number;
    state: TaskState;
    /** Tasks that are working, waiting on you or blocked; the ones that need you first. */
    open: { id: string; name: string; state: TaskState }[];
  })[];
  needsCount: number;
  working: TaskView[];
}

export interface TodayView {
  date: string;
  summary: string;
  counts: { tasks: number; done: number; working: number; needs: number };
  projects: { id: string; name: string; tasks: (TaskView & { outcome: string | null })[] }[];
}

export interface TaskDetail {
  task: TaskView;
  posts: FeedPost[];
  merged: { id: string; name: string }[];
}

export interface OrganizeView {
  projects: {
    id: string;
    name: string;
    folder: string | null;
    areas: { area: string | null; tasks: { id: string; name: string; state: TaskState }[] }[];
  }[];
  /** Open proposals. A merge carries the name of the task it would fold in. */
  proposals: (FeedPost & { fromTaskName: string | null })[];
  rules: Rule[];
}

export interface LiveView {
  projects: { id: string; name: string; tasks: TaskView[] }[];
  working: number;
  needs: number;
}

export interface Rule {
  id: string;
  text: string;
  /** Sessions whose folder starts with this path go to `projectId`. */
  folder: string | null;
  projectId: string | null;
  createdAt: number;
}

export interface Settings {
  /** Open finished runner tasks in the Claude desktop app. */
  openInApp: boolean;
  /** Let Zolt name tasks and suggest merges with a model. */
  zoltModel: boolean;
  /** Let Zolt post what an agent is doing during long turns. */
  progressPosts: boolean;
  /** Permission mode for tasks the runner starts. */
  permissionMode: "default" | "acceptEdits" | "plan";
}

export interface ServerEvent {
  type: "changed";
  at: number;
}

/**
 * Body of POST /api/hook, as Claude Code sends a command hook. Other agents' payloads
 * are translated into this shape first (see server/agents.ts).
 */
export interface HookInput {
  hook_event_name: string;
  session_id: string;
  cwd?: string;
  transcript_path?: string;
  prompt?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  message?: string;
  source?: string;
  stop_hook_active?: boolean;
  last_assistant_message?: string;
  /** False when the agent can't take replies from a hook; they wait for `zolt inbox`. */
  hand_replies?: boolean;
  /** Added by `zolt hook`: the env says the runner started this session. */
  zolt_runner?: boolean;
  zolt_task?: string;
  agent?: AgentKind;
}

/** What the hook command prints back to Claude Code, if anything. */
export interface HookOutput {
  decision?: "block";
  reason?: string;
  hookSpecificOutput?: { hookEventName: string; additionalContext: string };
}
