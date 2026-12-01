// Reads Claude Code session transcripts (JSON lines).

import { readFile } from "node:fs/promises";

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
      const entry = JSON.parse(lines[i] ?? "") as {
        type?: string;
        message?: { content?: unknown };
      };
      if (entry.type !== "assistant") continue;
      const content = entry.message?.content;
      if (typeof content === "string" && content.trim()) return content;
      if (Array.isArray(content)) {
        const text = content
          .filter((c): c is { type: string; text: string } => c?.type === "text")
          .map((c) => c.text)
          .join("\n")
          .trim();
        if (text) return text;
      }
    } catch {}
  }
  return null;
}
