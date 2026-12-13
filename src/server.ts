import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ChatMessage,
  clearChatFile,
  clearKey,
  loadKey,
  modelsCachePath,
  readChat,
  readConfig,
  readName,
  saveKey,
  saveModel,
  saveName,
  writeChat,
} from "./store";

const PUBLIC_DIR = join(import.meta.dir, "..", "public");
const API = "https://openrouter.ai/api/v1";
export const DEFAULT_MODEL = "openrouter/auto";
const MODEL_CACHE_MS = 12 * 60 * 60 * 1000;

/** Time of the last message from the app window. The server stops when the window is gone. */
let lastPingAt = 0;
export const getLastPingAt = () => lastPingAt;

/** Set when the welcome window finishes, so the launcher can open the main window. */
let onboardDone = false;
export const isOnboardDone = () => onboardDone;

type KeyInfo = {
  label?: string;
  limit?: number | null;
  usage?: number;
  limit_remaining?: number | null;
  is_free_tier?: boolean;
};

type Model = { id: string; name: string; context?: number };

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function errorMessage(raw: string, status: number): string {
  try {
    const parsed = JSON.parse(raw);
    const message = parsed?.error?.message ?? parsed?.message;
    if (typeof message === "string" && message) return message;
  } catch {
    /* not JSON */
  }
  return raw.trim() || `OpenRouter returned HTTP ${status}.`;
}

async function fetchKeyInfo(key: string): Promise<{ ok: true; info: KeyInfo } | { ok: false; error: string }> {
  try {
    const res = await fetch(`${API}/key`, { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) return { ok: false, error: errorMessage(await res.text(), res.status) };
    const body = (await res.json()) as { data?: KeyInfo };
    return { ok: true, info: body.data ?? {} };
  } catch {
    return { ok: false, error: "Cannot reach openrouter.ai. Check your connection." };
  }
}

async function loadModels(force = false): Promise<Model[]> {
  if (!force && existsSync(modelsCachePath)) {
    try {
      const cached = JSON.parse(readFileSync(modelsCachePath, "utf8"));
      if (Date.now() - cached.at < MODEL_CACHE_MS && Array.isArray(cached.models)) return cached.models;
    } catch {
      /* stale or broken cache */
    }
  }
  const res = await fetch(`${API}/models`);
  if (!res.ok) throw new Error(`Cannot load the model list (HTTP ${res.status}).`);
  const body = (await res.json()) as { data?: Array<Record<string, unknown>> };
  const models: Model[] = (body.data ?? []).map((m) => ({
    id: String(m.id),
    name: typeof m.name === "string" ? m.name : String(m.id),
    context: typeof m.context_length === "number" ? m.context_length : undefined,
  }));
  try {
    writeFileSync(modelsCachePath, JSON.stringify({ at: Date.now(), models }));
  } catch {
    /* cache is optional */
  }
  return models;
}

function serveFile(name: string, type: string): Response {
  try {
    return new Response(readFileSync(join(PUBLIC_DIR, name)), {
      headers: { "content-type": type, "cache-control": "no-store" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

async function handleApi(req: Request, path: string): Promise<Response> {
  const cfg = readConfig();

  if (path === "/api/ping" && req.method === "GET") {
    lastPingAt = Date.now();
    return json({ ok: true });
  }

  if (path === "/api/state" && req.method === "GET") {
    let keyHint: string | null = null;
    let credits: KeyInfo | null = null;
    const key = await loadKey();
    if (key) {
      keyHint = "…" + key.slice(-4);
      const result = await fetchKeyInfo(key);
      if (result.ok) credits = result.info;
    }
    return json({ hasKey: Boolean(key), keyHint, name: readName(), model: cfg.model ?? DEFAULT_MODEL, credits });
  }

  if (path === "/api/key" && req.method === "POST") {
    const body = (await req.json().catch(() => ({}))) as { key?: unknown };
    const key = typeof body.key === "string" ? body.key.trim() : "";
    if (!key.startsWith("sk-or-")) return json({ error: "That does not look like an OpenRouter key. It starts with sk-or-." }, 400);
    const result = await fetchKeyInfo(key);
    if (!result.ok) return json({ error: result.error }, 401);
    await saveKey(key);
    return json({ ok: true, keyHint: "…" + key.slice(-4), credits: result.info });
  }

  if (path === "/api/key" && req.method === "DELETE") {
    clearKey();
    return json({ ok: true });
  }

  if (path === "/api/name" && req.method === "POST") {
    const body = (await req.json().catch(() => ({}))) as { name?: unknown };
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 40) : "";
    if (!name) return json({ error: "Please type a name." }, 400);
    saveName(name);
    return json({ ok: true, name });
  }

  if (path === "/api/onboard" && req.method === "POST") {
    onboardDone = true;
    return json({ ok: true });
  }

  if (path === "/api/model" && req.method === "POST") {
    const body = (await req.json().catch(() => ({}))) as { model?: unknown };
    if (typeof body.model !== "string" || !body.model.trim()) return json({ error: "No model given." }, 400);
    saveModel(body.model.trim());
    return json({ ok: true, model: body.model.trim() });
  }

  if (path === "/api/models" && req.method === "GET") {
    const url = new URL(req.url);
    try {
      return json({ models: await loadModels(url.searchParams.get("refresh") === "1") });
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : "Cannot load models." }, 502);
    }
  }

  if (path === "/api/chat" && req.method === "GET") {
    return json({ messages: readChat() });
  }

  if (path === "/api/chat" && req.method === "PUT") {
    const body = (await req.json().catch(() => ({}))) as { messages?: unknown };
    if (!Array.isArray(body.messages)) return json({ error: "No messages." }, 400);
    const messages: ChatMessage[] = body.messages
      .filter((m: ChatMessage) => (m?.role === "user" || m?.role === "assistant") && typeof m?.content === "string")
      .map((m: ChatMessage) => ({ role: m.role, content: m.content }));
    writeChat(messages);
    return json({ ok: true, count: messages.length });
  }

  if (path === "/api/chat" && req.method === "DELETE") {
    clearChatFile();
    return json({ ok: true });
  }

  if (path === "/api/chat" && req.method === "POST") {
    const key = await loadKey();
    if (!key) return json({ error: "No API key saved. Open settings and paste one." }, 400);

    const body = (await req.json().catch(() => ({}))) as { model?: unknown; messages?: unknown };
    if (!Array.isArray(body.messages) || body.messages.length === 0) return json({ error: "No messages." }, 400);
    const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : cfg.model ?? DEFAULT_MODEL;

    let upstream: Response;
    try {
      upstream = await fetch(`${API}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "http://ordesk.local",
          "X-Title": "ORDesk",
        },
        body: JSON.stringify({ model, messages: body.messages, stream: true }),
        signal: req.signal,
      });
    } catch {
      return json({ error: "Cannot reach openrouter.ai. Check your connection." }, 502);
    }

    if (!upstream.ok || !upstream.body) {
      return json({ error: errorMessage(await upstream.text(), upstream.status) }, upstream.status || 502);
    }

    // Pass OpenRouter's event stream straight to the window.
    return new Response(upstream.body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        "x-accel-buffering": "no",
      },
    });
  }

  return json({ error: "Unknown endpoint." }, 404);
}

export function startServer(token: string) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 120,
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;

      if (path === "/" || path === "/index.html") return serveFile("index.html", "text/html; charset=utf-8");
      if (path === "/welcome" || path === "/welcome.html") return serveFile("welcome.html", "text/html; charset=utf-8");
      if (path === "/welcome.js") return serveFile("welcome.js", "text/javascript; charset=utf-8");
      if (path === "/app.js") return serveFile("app.js", "text/javascript; charset=utf-8");
      if (path === "/window-controls.js") return serveFile("window-controls.js", "text/javascript; charset=utf-8");
      if (path === "/style.css") return serveFile("style.css", "text/css; charset=utf-8");
      if (!path.startsWith("/api/")) return new Response("Not found", { status: 404 });

      const host = (req.headers.get("host") ?? "").toLowerCase();
      if (!host.startsWith("127.0.0.1:") && !host.startsWith("localhost:")) return json({ error: "Bad host." }, 403);
      if (req.headers.get("x-ordesk-token") !== token) return json({ error: "Not allowed." }, 403);

      try {
        return await handleApi(req, path);
      } catch (error) {
        console.error("[ordesk]", error);
        return json({ error: "Something went wrong in ORDesk." }, 500);
      }
    },
  });
}
