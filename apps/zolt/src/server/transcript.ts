// Reads agent session transcripts (JSON lines): Claude Code's, Codex rollouts and
// Antigravity's transcript_full.jsonl.

import { open, readFile } from "node:fs/promises";

function textParts(content: unknown): string | null {
  if (typeof content === "string") return content.trim() || null;
  if (!Array.isArray(content)) return null;
  const text = content
    .filter(
      (c): c is { type: string; text: string } =>
        (c?.type === "text" || c?.type === "output_text") && typeof c.text === "string",
    )
    .map((c) => c.text)
    .join("\n")
    .trim();
  return text || null;
}

/** The assistant's text in one transcript line, whichever agent wrote it. */
function assistantText(entry: Record<string, unknown>): string | null {
  // Claude Code
  if (entry.type === "assistant") {
    return textParts((entry.message as { content?: unknown } | undefined)?.content);
  }
  // Codex
  const payload = entry.payload as Record<string, unknown> | undefined;
  if (
    entry.type === "response_item" &&
    payload?.type === "message" &&
    payload.role === "assistant"
  ) {
    return textParts(payload.content);
  }
  // Antigravity
  if (entry.source === "MODEL" && entry.type === "PLANNER_RESPONSE") {
    return typeof entry.content === "string" ? entry.content.trim() || null : null;
  }
  return null;
}

/** The last thing the assistant said, from the session transcript. */
export async function lastAssistantText(path: string | undefined): Promise<string | null> {
  if (!path) return null;
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return null;
  }
  const lines = raw.trimEnd().split("\n");
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 400; i--) {
    try {
      const text = assistantText(JSON.parse(lines[i] ?? "") as Record<string, unknown>);
      if (text) return text;
    } catch {}
  }
  return null;
}

const CHUNK = 512 * 1024;

/** Reads up to `CHUNK` bytes from the start and from the end of a file. */
async function headAndTail(path: string): Promise<{ head: string; tail: string } | null> {
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    file = await open(path, "r");
    const size = (await file.stat()).size;
    const read = async (from: number, length: number) => {
      const buf = Buffer.alloc(length);
      const { bytesRead } = (await file?.read(buf, 0, length, from)) ?? { bytesRead: 0 };
      return buf.subarray(0, bytesRead).toString("utf8");
    };
    const head = await read(0, Math.min(size, CHUNK));
    const tail = size > CHUNK ? await read(size - CHUNK, CHUNK) : head;
    return { head, tail };
  } catch {
    return null;
  } finally {
    await file?.close();
  }
}

function entries(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      out.push(JSON.parse(line) as Record<string, unknown>);
    } catch {}
  }
  return out;
}

function promptText(entry: Record<string, unknown>): string | null {
  if (entry.type !== "user" || entry.isMeta) return null;
  const content = (entry.message as { content?: unknown } | undefined)?.content;
  let text = "";
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    if (content.some((c) => c?.type === "tool_result")) return null;
    text = content
      .filter((c): c is { type: string; text: string } => c?.type === "text")
      .map((c) => c.text)
      .join("\n");
  }
  text = text.trim();
  return text && !text.startsWith("<") ? text : null;
}

/**
 * The session's title as Claude Code shows it (renamed or generated), and the
 * first prompt you typed. Either is null when the transcript does not have it.
 */
export async function sessionNames(
  path: string | undefined,
): Promise<{ title: string | null; firstPrompt: string | null }> {
  const none = { title: null, firstPrompt: null };
  if (!path) return none;
  const chunks = await headAndTail(path);
  if (!chunks) return none;
  let title: string | null = null;
  for (const e of entries(chunks.tail)) {
    const t =
      e.type === "custom-title"
        ? e.customTitle
        : e.type === "agent-name"
          ? e.agentName
          : e.type === "summary"
            ? e.summary
            : e.type === "ai-title"
              ? e.aiTitle
              : undefined;
    if (typeof t === "string" && t.trim()) title = t.trim();
  }
  let firstPrompt: string | null = null;
  for (const e of entries(chunks.head)) {
    firstPrompt = promptText(e);
    if (firstPrompt) break;
  }
  return { title, firstPrompt };
}
