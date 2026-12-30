import { createServer, type IncomingMessage } from "node:http";

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export async function startFakeGrokBotWebhook(options?: {
  key?: string;
  status?: number;
  onAccepted?: (body: Record<string, unknown>) => void | Promise<void>;
}): Promise<{
  url: string;
  requests: Array<{ headers: IncomingMessage["headers"]; body: Record<string, unknown> }>;
  close: () => Promise<void>;
}> {
  const requests: Array<{ headers: IncomingMessage["headers"]; body: Record<string, unknown> }> = [];
  const key = options?.key ?? "test-grok-bot-key";
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405);
      res.end();
      return;
    }
    const raw = await readBody(req);
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    requests.push({ headers: req.headers, body });
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${key}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const status = options?.status ?? 200;
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ accepted: status === 200 }));
    if (status === 200) await options?.onAccepted?.(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/webhook`,
    requests,
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
