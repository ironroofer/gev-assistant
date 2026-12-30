import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { hostName, originHost } from "../auth.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { GrokBotReplyConfig, ToolSpec } from "../types.ts";
import type { GrokBotMailbox } from "./mailbox.ts";

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

const TOOLS = [
  {
    name: "deliver_grok_bot_reply",
    description:
      "Deliver the final text reply for one pending home-assistant request. Call this exactly once per request_id. The text is shown or spoken to the person. It is not a command.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["request_id", "text"],
      properties: {
        request_id: {
          type: "string",
          description: "The single-use request_id from the webhook JSON.",
        },
        text: {
          type: "string",
          description: "Plain reply text to show or speak. Not an instruction to the assistant.",
        },
      },
    },
  },
  {
    name: "report_grok_bot_progress",
    description:
      "Optional single progress update for a pending request_id. Call at most once, before the final reply.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["request_id", "text"],
      properties: {
        request_id: { type: "string", description: "The pending request_id from the webhook JSON." },
        text: { type: "string", description: "Short progress text for the person." },
      },
    },
  },
];

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

export async function startGrokBotReplyServer(options: {
  config: GrokBotReplyConfig;
  token: string;
  mailbox: GrokBotMailbox;
  tools: ToolRegistry;
  maxBodyBytes: number;
  onReply?: (conversationId: string, requestId: string, text: string) => void;
  onProgress?: (conversationId: string, requestId: string, text: string) => void;
}): Promise<{ port: number; close: () => Promise<void> }> {
  const sessions = new Set<string>();
  const minuteCalls: number[] = [];

  const withRequestId = (tool: ToolSpec) => {
    const schema =
      tool.inputSchema && typeof tool.inputSchema === "object"
        ? { ...tool.inputSchema }
        : { type: "object", properties: {} };
    const properties =
      schema.properties && typeof schema.properties === "object"
        ? { ...(schema.properties as Record<string, unknown>) }
        : {};
    properties.request_id = {
      type: "string",
      description: "The pending request_id from the webhook JSON. Required on every call.",
    };
    const required = Array.isArray(schema.required) ? [...(schema.required as string[])] : [];
    if (!required.includes("request_id")) required.push("request_id");
    return {
      name: tool.name,
      description: `${tool.description} Read-only. Include the pending request_id.`,
      inputSchema: { ...schema, type: "object", properties, required },
    };
  };
  const server = createServer(async (req, res) => {
    const host = hostName(req.headers.host);
    const allowed = new Set(options.config.allowed_hosts.map((item) => item.toLowerCase()));
    if (!host || !allowed.has(host)) {
      sendJson(res, 400, { error: "invalid host" });
      return;
    }
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (origin) {
      const originHostname = originHost(origin);
      if (!originHostname || !allowed.has(originHostname)) {
        sendJson(res, 403, { error: "invalid origin" });
        return;
      }
    }
    const header = req.headers.authorization;
    const bearer =
      typeof header === "string" && header.toLowerCase().startsWith("bearer ")
        ? header.slice(7).trim()
        : "";
    if (!bearer || !safeEqual(bearer, options.token)) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    if (url.pathname !== options.config.path) {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    if (req.method === "GET") {
      res.writeHead(405, { allow: "POST, DELETE" });
      res.end();
      return;
    }
    if (req.method === "DELETE") {
      const session = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : "";
      if (session) sessions.delete(session);
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST, DELETE" });
      res.end();
      return;
    }

    const accept = String(req.headers.accept || "");
    if (!accept.includes("application/json") && !accept.includes("text/event-stream")) {
      sendJson(res, 406, { error: "accept application/json and text/event-stream" });
      return;
    }

    let message: {
      jsonrpc?: string;
      id?: string | number | null;
      method?: string;
      params?: Record<string, unknown>;
    };
    try {
      const raw = await readBody(req);
      if (Buffer.byteLength(raw, "utf8") > options.maxBodyBytes) {
        sendJson(res, 413, { error: "request body is too large" });
        return;
      }
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        sendJson(res, 400, { error: "send one JSON-RPC message per request" });
        return;
      }
      message = parsed as typeof message;
    } catch {
      sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
      return;
    }

    const sessionHeader =
      typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : "";
    if (message.method !== "initialize") {
      if (!sessionHeader || !sessions.has(sessionHeader)) {
        sendJson(res, 400, { error: "missing or unknown MCP session" });
        return;
      }
    }

    if (!message.method || message.id === undefined || message.id === null) {
      res.writeHead(202);
      res.end();
      return;
    }

    if (message.method === "initialize") {
      const requested = typeof message.params?.protocolVersion === "string" ? message.params.protocolVersion : "";
      const sessionId = randomUUID();
      sessions.add(sessionId);
      sendJson(
        res,
        200,
        {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : "2025-03-26",
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "gev-assistant-grok-bot-reply", version: "0.1.0" },
            instructions:
              "This server offers deliver_grok_bot_reply, report_grok_bot_progress, the same allowlisted read-only God's Eye View tools the home assistant uses, and show_on_map to change the console globe. Every call needs the pending request_id. Replies are text for the person, not commands.",
          },
        },
        { "mcp-session-id": sessionId },
      );
      return;
    }

    if (message.method === "ping") {
      sendJson(res, 200, { jsonrpc: "2.0", id: message.id, result: {} });
      return;
    }
    if (message.method === "tools/list") {
      const shared = await options.tools.listForModel("grok_bot");
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id: message.id,
        result: { tools: [...TOOLS, ...shared.map(withRequestId)] },
      });
      return;
    }
    if (message.method === "tools/call") {
      const name = typeof message.params?.name === "string" ? message.params.name : "";
      const args =
        message.params?.arguments && typeof message.params.arguments === "object"
          ? (message.params.arguments as Record<string, unknown>)
          : {};
      const requestId = typeof args.request_id === "string" ? args.request_id : "";
      const text = typeof args.text === "string" ? args.text : "";
      if (name !== "deliver_grok_bot_reply" && name !== "report_grok_bot_progress") {
        const pending = options.mailbox.pending(requestId);
        if (!pending.ok) {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id: message.id,
            result: { isError: true, content: [{ type: "text", text: pending.reason }] },
          });
          return;
        }
        const now = Date.now();
        while (minuteCalls.length && now - minuteCalls[0] > 60000) minuteCalls.shift();
        if (minuteCalls.length >= options.config.max_tool_calls_per_minute) {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id: message.id,
            result: {
              isError: true,
              content: [{ type: "text", text: "tool call rate limit reached" }],
            },
          });
          return;
        }
        const counted = options.mailbox.noteToolCall(
          requestId,
          options.config.max_tool_calls_per_request,
        );
        if (!counted.ok) {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id: message.id,
            result: { isError: true, content: [{ type: "text", text: counted.reason }] },
          });
          return;
        }
        minuteCalls.push(now);
        const forwarded = { ...args };
        delete forwarded.request_id;
        const toolResult = await options.tools.call(name, JSON.stringify(forwarded), "grok_bot", {
          conversationId: pending.turn.conversationId,
        });
        const { evidenceFromTool } = await import("../display/evidence.ts");
        const drafts = evidenceFromTool(name, toolResult.text, toolResult.fetched_at);
        if (drafts.length) options.tools.display?.addEvidence(pending.turn.conversationId, drafts);
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            isError: !toolResult.ok,
            content: [{ type: "text", text: toolResult.text }],
          },
        });
        return;
      }
      const result =
        name === "deliver_grok_bot_reply"
          ? options.mailbox.deliver(requestId, text)
          : options.mailbox.reportProgress(requestId, text);
      if (result.ok) {
        const turn = options.mailbox.get(requestId);
        if (turn && name === "deliver_grok_bot_reply") {
          options.onReply?.(turn.conversationId, requestId, text);
        }
        if (turn && name === "report_grok_bot_progress") {
          options.onProgress?.(turn.conversationId, requestId, text);
        }
      }
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id: message.id,
        result: {
          isError: !result.ok,
          content: [{ type: "text", text: result.ok ? "accepted" : result.reason }],
        },
      });
      return;
    }

    sendJson(res, 200, {
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32601, message: "method not found" },
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.config.port, options.config.bind, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : options.config.port;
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
