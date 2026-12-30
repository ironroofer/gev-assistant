import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { authorize, assertBindAllowed } from "./auth.ts";
import type { Runtime } from "./app.ts";
import { transcribeWav, whisperStatus } from "./voice/whisper.ts";
import type { AskRequest, ForcedRoute } from "./types.ts";

const WEB = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "web/index.html"), "utf8");
const CONSOLE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "web/console.html"), "utf8");

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": typeof body === "string" ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(payload);
}

function readBinaryBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) reject(new Error("request body too large"));
      else resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function parseAsk(raw: string): AskRequest {
  const body = JSON.parse(raw) as Record<string, unknown>;
  if (typeof body.conversation_id !== "string" || !body.conversation_id.trim()) {
    throw new Error("conversation_id is required");
  }
  const action = body.grok_bot_action;
  if (action !== undefined && action !== "connect" && action !== "disconnect") {
    throw new Error("invalid grok_bot_action");
  }
  const text =
    typeof body.text === "string" && body.text.trim()
      ? body.text
      : action === "connect"
        ? "connect me to Grok Bot"
        : action === "disconnect"
          ? "back to local"
          : "";
  if (!text.trim()) {
    throw new Error("text is required");
  }
  const route = body.route;
  const allowed: ForcedRoute[] = ["auto", "deterministic", "local", "complex", "second_opinion", "grok_bot"];
  if (route !== undefined && (typeof route !== "string" || !allowed.includes(route as ForcedRoute))) {
    throw new Error("invalid route");
  }
  return {
    conversation_id: body.conversation_id,
    text,
    stream: Boolean(body.stream),
    route: (route as ForcedRoute | undefined) ?? "auto",
    speech: Boolean(body.speech),
    private: Boolean(body.private),
    grok_bot_action: action as "connect" | "disconnect" | undefined,
  };
}

export async function startServer(runtime: Runtime, accessToken: string | undefined) {
  assertBindAllowed(runtime.config.bind, accessToken);
  const server = createServer(async (req, res) => {
    const auth = authorize(req, {
      bind: runtime.config.bind,
      allowed_hosts: runtime.config.allowed_hosts,
      accessToken,
    });
    if (!auth.ok) {
      send(res, auth.status, { error: auth.error });
      return;
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    try {
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/chat")) {
        send(res, 200, WEB);
        return;
      }
      if (req.method === "GET" && url.pathname === "/console") {
        send(res, 200, CONSOLE);
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/display/hello") {
        const body = JSON.parse(await readBody(req)) as { conversation_id?: string };
        if (!body.conversation_id) {
          send(res, 400, { error: "conversation_id is required" });
          return;
        }
        runtime.display.noteConsole(body.conversation_id);
        send(res, 200, runtime.engine.conversationView(body.conversation_id));
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/display/applied") {
        const body = JSON.parse(await readBody(req)) as {
          conversation_id?: string;
          id?: string;
          ok?: boolean;
          steps?: Array<{ step?: string; ok?: boolean; error?: string }>;
          error?: string;
        };
        if (!body.conversation_id || !body.id) {
          send(res, 400, { error: "conversation_id and id are required" });
          return;
        }
        const steps = Array.isArray(body.steps)
          ? body.steps
              .filter((step) => typeof step?.step === "string")
              .map((step) => ({
                step: String(step.step),
                ok: step.ok !== false,
                ...(typeof step.error === "string" ? { error: step.error } : {}),
              }))
          : [];
        const reported = runtime.display.reportApplied(body.conversation_id, {
          id: body.id,
          ok: body.ok === true,
          steps,
          ...(typeof body.error === "string" ? { error: body.error } : {}),
        });
        if (!reported.ok) {
          send(res, 409, { error: reported.error });
          return;
        }
        send(res, 200, runtime.engine.conversationView(body.conversation_id));
        return;
      }
      if (req.method === "GET" && url.pathname === "/health") {
        send(res, 200, { ok: true });
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/status") {
        send(res, 200, {
          adapters: await runtime.engine.adapterStatuses(),
          gev_available: await runtime.tools.mcp.ensure(),
          chatgpt: runtime.oauth.status(),
          grok_bot: runtime.engine.grokBotStatus(),
          voice: await whisperStatus(runtime.config.voice),
        });
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/v1/conversations/")) {
        const id = decodeURIComponent(url.pathname.slice("/v1/conversations/".length));
        if (!id) {
          send(res, 400, { error: "conversation id is required" });
          return;
        }
        send(res, 200, runtime.engine.conversationView(id));
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/transcribe") {
        const limit = Math.max(runtime.config.voice.max_bytes, 64_000) + 4096;
        let audio: Buffer;
        try {
          audio = await readBinaryBody(req, limit);
        } catch {
          send(res, 413, { error: "Audio clip is too large." });
          return;
        }
        const outcome = await transcribeWav(audio, runtime.config.voice);
        if (!outcome.ok) {
          send(res, outcome.status, { error: outcome.error });
          return;
        }
        runtime.logger.info("transcribed", {
          duration_s: outcome.result.duration_s,
          elapsed_ms: outcome.result.elapsed_ms,
          silent: outcome.result.silent,
        });
        send(res, 200, outcome.result);
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/ask") {
        const ask = parseAsk(await readBody(req));
        runtime.logger.info("ask", {
          conversation_id: ask.conversation_id,
          route: ask.route,
          speech: ask.speech,
          private: ask.private,
        });
        if (ask.stream) {
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-store",
            connection: "keep-alive",
          });
          const result = await runtime.engine.ask(ask, (delta) => {
            res.write(`data: ${JSON.stringify({ type: "delta", text: delta })}\n\n`);
          });
          res.write(`data: ${JSON.stringify({ type: "done", ...result })}\n\n`);
          res.end();
          return;
        }
        const result = await runtime.engine.ask(ask);
        runtime.logger.info("answered", {
          route: result.metadata.route,
          adapter: result.metadata.adapter,
          elapsed_ms: result.metadata.elapsed_ms,
          tools: result.metadata.tools_used,
        });
        send(res, 200, result);
        return;
      }
      send(res, 404, { error: "not found" });
    } catch (error) {
      runtime.logger.error("request failed", {
        error: error instanceof Error ? error.message : "error",
      });
      send(res, 400, { error: error instanceof Error ? error.message : "bad request" });
    }
  });

  return new Promise<{ port: number; close: () => Promise<void> }>((resolve, reject) => {
    server.once("error", reject);
    server.listen(runtime.config.port, runtime.config.bind, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : runtime.config.port;
      resolve({
        port,
        close: () =>
          new Promise((done, fail) => {
            server.closeAllConnections();
            server.close((err) => (err ? fail(err) : done()));
          }),
      });
    });
  });
}
