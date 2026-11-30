import { useCallback, useEffect, useRef, useState } from "react";

export class ApiError extends Error {}

export async function api<T = unknown>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(data.error ?? `The server answered ${res.status}`);
  return data as T;
}

type Listener = () => void;
const listeners = new Set<Listener>();
let source: EventSource | null = null;

function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  if (!source) {
    source = new EventSource("/api/events");
    source.onmessage = () => {
      for (const l of listeners) l();
    };
  }
  return () => listeners.delete(fn);
}

/** Loads a view and reloads it whenever the server says something changed. */
export function useData<T>(path: string | null, everyMs = 30_000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(path);
  current.current = path;

  const load = useCallback(async () => {
    if (!path) return;
    try {
      const next = await api<T>(path);
      if (current.current === path) {
        setData(next);
        setError(null);
      }
    } catch (err) {
      if (current.current === path) setError((err as Error).message);
    }
  }, [path]);

  useEffect(() => {
    setData(null);
    void load();
    const off = subscribe(() => void load());
    const timer = setInterval(() => void load(), everyMs);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [load, everyMs]);

  return { data, error, reload: load };
}

function readRoute(): string[] {
  return (window.location.hash.replace(/^#\/?/, "") || "")
    .split("/")
    .filter(Boolean)
    .map(decodeURIComponent);
}

export function useRoute(): string[] {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const on = () => {
      setRoute(readRoute());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}
