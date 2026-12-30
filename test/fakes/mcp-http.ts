export async function mcpHttpCall(options: {
  port: number;
  token: string;
  host?: string;
  path?: string;
  sessionId?: string;
  body: unknown;
  method?: string;
}): Promise<{ status: number; headers: Headers; json: unknown; text: string }> {
  const response = await fetch(`http://127.0.0.1:${options.port}${options.path ?? "/mcp"}`, {
    method: options.method ?? "POST",
    headers: {
      host: options.host ?? `127.0.0.1:${options.port}`,
      authorization: `Bearer ${options.token}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...(options.sessionId ? { "mcp-session-id": options.sessionId } : {}),
    },
    body: options.method === "GET" ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { detail: text };
  }
  return { status: response.status, headers: response.headers, json, text };
}

export async function openMcpSession(port: number, token: string): Promise<string> {
  const init = await mcpHttpCall({
    port,
    token,
    body: {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "fake-grok-bot", version: "0" },
      },
    },
  });
  const session = init.headers.get("mcp-session-id");
  if (!session) throw new Error(`initialize failed: ${init.status} ${init.text}`);
  await mcpHttpCall({
    port,
    token,
    sessionId: session,
    body: { jsonrpc: "2.0", method: "notifications/initialized" },
  });
  return session;
}

export async function callReplyTool(options: {
  port: number;
  token: string;
  sessionId: string;
  name: string;
  requestId: string;
  text: string;
}): Promise<{ isError: boolean; text: string }> {
  const result = await mcpHttpCall({
    port: options.port,
    token: options.token,
    sessionId: options.sessionId,
    body: {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: options.name,
        arguments: { request_id: options.requestId, text: options.text },
      },
    },
  });
  const payload = result.json as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
  };
  return {
    isError: Boolean(payload.result?.isError),
    text: payload.result?.content?.[0]?.text ?? result.text,
  };
}
