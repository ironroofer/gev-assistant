import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export interface FakeOpenAIOptions {
  model: string;
  reply?: string | ((body: Record<string, unknown>) => string);
  toolCall?: { name: string; arguments: Record<string, unknown> } | null;
  onRequest?: (body: Record<string, unknown>, headers: IncomingMessage["headers"]) => void;
  fail?: boolean;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export async function startFakeOpenAI(options: FakeOpenAIOptions): Promise<{
  url: string;
  requests: Record<string, unknown>[];
  close: () => Promise<void>;
}> {
  const requests: Record<string, unknown>[] = [];
  const server = createServer(async (req, res) => {
    if (req.url?.startsWith("/v1/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: options.model }] }));
      return;
    }
    if (req.method === "POST" && req.url?.startsWith("/v1/chat/completions")) {
      const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
      requests.push(body);
      options.onRequest?.(body, req.headers);
      if (options.fail) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "down" }));
        return;
      }
      const messages = (body.messages as Array<{ role?: string; content?: string }>) ?? [];
      const sawTool = messages.some((message) => message.role === "tool");
      const wantsTool = Boolean(options.toolCall) && !sawTool;
      const text =
        typeof options.reply === "function"
          ? options.reply(body)
          : options.reply ?? `local:${options.model}`;
      if (body.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        if (wantsTool && options.toolCall) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_1",
                        function: {
                          name: options.toolCall.name,
                          arguments: JSON.stringify(options.toolCall.arguments),
                        },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
        } else {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
        }
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      const payload = wantsTool && options.toolCall
        ? {
            model: options.model,
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: {
                        name: options.toolCall.name,
                        arguments: JSON.stringify(options.toolCall.arguments),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }
        : {
            model: options.model,
            choices: [{ finish_reason: "stop", message: { role: "assistant", content: text } }],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}
