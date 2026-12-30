import { createServer, type IncomingMessage } from "node:http";
import { generateKeyPairSync, sign } from "node:crypto";

function b64url(input: Buffer | string): string {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export interface FakeSiwcOptions {
  models?: Array<{ slug: string; display_name: string; visibility?: string }>;
  planLimit?: boolean;
  earlyStreamEnd?: boolean;
  expireAccess?: boolean;
  toolCall?: { name: string; arguments: Record<string, unknown> } | null;
}

export async function startFakeSiwc(options: FakeSiwcOptions = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  const issuedClientId = "oaiapp_test_client";
  let refreshCount = 0;
  let accessSerial = 1;
  const requests: Array<{ path: string; body: unknown }> = [];

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/.well-known/openid-configuration") {
      const port = (server.address() as { port: number }).port;
      const issuer = `http://127.0.0.1:${port}`;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          revocation_endpoint: `${issuer}/revoke`,
          jwks_uri: `${issuer}/jwks`,
        }),
      );
      return;
    }
    if (url.pathname === "/jwks") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ keys: [{ ...jwk, kid: "test", alg: "RS256", use: "sig" }] }));
      return;
    }
    if (url.pathname === "/authorize") {
      const redirect = url.searchParams.get("redirect_uri") || "";
      const state = url.searchParams.get("state") || "";
      const nonce = url.searchParams.get("nonce") || "";
      const clientId = url.searchParams.get("client_id") || "";
      const callback = new URL(redirect);
      callback.searchParams.set("code", `code-${nonce}`);
      callback.searchParams.set("state", state);
      if (clientId === "dynamic_agent_client") callback.searchParams.set("client_id", issuedClientId);
      res.writeHead(302, { location: callback.toString() });
      res.end();
      return;
    }
    if (url.pathname === "/token" && req.method === "POST") {
      const body = new URLSearchParams(await readBody(req));
      requests.push({ path: "/token", body: Object.fromEntries(body) });
      const grant = body.get("grant_type");
      if (grant === "refresh_token") {
        refreshCount += 1;
        if (body.get("refresh_token") === "dead") {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
      }
      const nonce = (body.get("code") || "").replace(/^code-/, "") || "refresh-nonce";
      const now = Math.floor(Date.now() / 1000);
      const header = b64url(JSON.stringify({ alg: "RS256", kid: "test", typ: "JWT" }));
      const claims = {
        iss: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
        aud: issuedClientId,
        exp: now + 3600,
        iat: now,
        nonce: grant === "refresh_token" ? "refresh-nonce" : nonce,
        sub: "user-1",
        email: "home@example.invalid",
      };
      // For refresh we do not re-validate nonce in the adapter; ID token is optional.
      const payload = b64url(JSON.stringify(claims));
      const signature = b64url(sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey));
      accessSerial += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: `access-${accessSerial}`,
          refresh_token: `refresh-${refreshCount + 1}`,
          id_token: `${header}.${payload}.${signature}`,
          token_type: "Bearer",
          expires_in: options.expireAccess ? 1 : 3600,
          scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
        }),
      );
      return;
    }
    if (url.pathname === "/revoke" && req.method === "POST") {
      res.writeHead(200);
      res.end();
      return;
    }
    if (url.pathname === "/v1/models") {
      const models = options.models ?? [
        { slug: "gpt-6.3-astra", display_name: "Astra", visibility: "list" },
        { slug: "gpt-6.1-sol", display_name: "Sol", visibility: "list" },
      ];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models }));
      return;
    }
    if (url.pathname === "/v1/responses" && req.method === "POST") {
      const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
      requests.push({ path: "/v1/responses", body });
      if (body.store !== false || body.stream !== true) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "bad_request", message: "store/stream contract" } }));
        return;
      }
      if (options.planLimit) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            type: "response.failed",
            response: { error: { code: "subscription_sharing_usage_limit_exceeded" } },
          })}\n\n`,
        );
        res.end();
        return;
      }
      const input = Array.isArray(body.input) ? body.input : [];
      const sawTool = input.some(
        (item) => item && typeof item === "object" && (item as { type?: string }).type === "function_call_output",
      );
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (options.toolCall && !sawTool) {
        res.write(
          `data: ${JSON.stringify({
            type: "response.output_item.done",
            item: {
              type: "function_call",
              call_id: "call_1",
              name: options.toolCall.name,
              arguments: JSON.stringify(options.toolCall.arguments),
            },
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            type: "response.completed",
            response: { usage: { input_tokens: 8, output_tokens: 4 }, output: [] },
          })}\n\n`,
        );
        res.end();
        return;
      }
      res.write(
        `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "chatgpt-plan-answer" })}\n\n`,
      );
      if (!options.earlyStreamEnd) {
        res.write(
          `data: ${JSON.stringify({
            type: "response.completed",
            response: { usage: { input_tokens: 8, output_tokens: 4 }, output: [] },
          })}\n\n`,
        );
      }
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    issuer: `http://127.0.0.1:${port}`,
    apiBase: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
