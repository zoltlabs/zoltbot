#!/usr/bin/env node
// Fills a running Zoltbot server with sample sessions, posts and questions.
// Run the server with a throwaway ZOLT_HOME first:
//   ZOLT_HOME=/tmp/zolt-demo ZOLT_NO_MODEL=1 pnpm start
//   ZOLT_HOME=/tmp/zolt-demo node apps/zolt/scripts/demo.mjs

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const home = process.env.ZOLT_HOME ?? join(homedir(), ".zoltbot");
const url = process.env.ZOLT_URL ?? `http://127.0.0.1:${process.env.ZOLT_PORT ?? 4777}`;
const token = readFileSync(join(home, "token"), "utf8").trim();

async function call(path, body) {
  const res = await fetch(`${url}/api${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

const hook = (event, session, extra = {}) =>
  call("/hook", { hook_event_name: event, session_id: session, ...extra });

async function session(id, cwd, prompt, steps, end) {
  await hook("SessionStart", id, { cwd });
  await hook("UserPromptSubmit", id, { prompt });
  for (const [tool, input] of steps)
    await hook("PostToolUse", id, { tool_name: tool, tool_input: input });
  if (end) await hook("Stop", id, { last_assistant_message: end });
}

const P = "/Users/you/Projects";

await session(
  "demo-quiz-1",
  `${P}/quiz-app`,
  "Add a daily streak counter to the home screen",
  [
    ["Read", { file_path: `${P}/quiz-app/src/Home.tsx` }],
    ["Edit", { file_path: `${P}/quiz-app/src/Home.tsx` }],
    ["Bash", { command: "pnpm test streak" }],
  ],
  "Added the streak counter. It resets at local midnight and has tests for the timezone edge.",
);

await session("demo-site-1", `${P}/website`, "Rewrite the landing page hero and make two options", [
  ["Write", { file_path: `${P}/website/app/page.tsx` }],
]);
await call("/posts", {
  session: "demo-site-1",
  kind: "question",
  text: "Two hero options are ready. A leads with today’s question, B leads with your streak. Which one ships?",
  options: [
    { label: "A: today’s question", detail: "Shows the product in one line" },
    { label: "B: your streak", detail: "Leans on the habit" },
  ],
});

await session("demo-zolt-1", `${P}/zoltbot`, "Build the feed server and hooks", [
  ["Edit", { file_path: `${P}/zoltbot/apps/zolt/src/server/store.ts` }],
  ["Bash", { command: "pnpm test" }],
  ["Edit", { file_path: `${P}/zoltbot/apps/zolt/web/screens/Feed.tsx` }],
]);
await call("/posts", {
  session: "demo-zolt-1",
  text: "Server, hooks and runner are in. 15 tests pass. Starting on the web screens.",
});

await session("demo-site-2", `${P}/website`, "Cut three 30 second reels for the launch", [
  ["Bash", { command: "ffmpeg -i take1.mov -t 30 reel1.mp4" }],
]);
await call("/posts", {
  session: "demo-site-2",
  kind: "blocked",
  text: "The voiceover service needs a new API key before I can render the reels.",
});

await session(
  "demo-ops-1",
  `${P}/ops`,
  "Check last night’s backups",
  [["Bash", { command: "restic snapshots --latest 3" }]],
  "All three backups finished. The newest is 2.1 GB, up 40 MB from yesterday.",
);

await hook("Notification", "demo-zolt-1", {
  message: "Claude needs your permission to use Bash",
});
await hook("PostToolUse", "demo-zolt-1", {
  tool_name: "Bash",
  tool_input: { command: "pnpm build" },
});

console.log(`Sample data is in ${url}`);
