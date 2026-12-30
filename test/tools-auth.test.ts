import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { after, before, test } from "node:test";
import { createRuntime } from "../src/app.ts";
import { startServer } from "../src/server.ts";
import { startFakeOpenAI } from "./fakes/openai.ts";
import { FAKE_MCP_JS, tempDir, testConfig, writeFakeGevCheckout } from "./helpers.ts";

function rawRequest(
  port: number,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path: "/health", method: "GET", headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(chunk as Buffer));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

let local: Awaited<ReturnType<typeof startFakeOpenAI>>;

before(async () => {
  local = await startFakeOpenAI({
    model: "qwen4-ud-iq2xxs",
    reply: (body) => {
      const messages = (body.messages as Array<{ role?: string; content?: string }>) ?? [];
      const tool = messages.find((message) => message.role === "tool");
      return tool?.content ? `used-tool:${tool.content}` : "no-tool";
    },
    toolCall: { name: "get_earthquakes", arguments: {} },
  });
});

after(async () => {
  await local.close();
});

test("allowlist hides action tools and still answers", async () => {
  const dir = tempDir();
  const checkout = writeFakeGevCheckout(dir, FAKE_MCP_JS);
  const runtime = await createRuntime(testConfig({ dir, localUrl: local.url, checkout }));
  const tools = await runtime.tools.listForModel();
  assert.ok(tools.some((tool) => tool.name === "get_earthquakes"));
  assert.equal(tools.some((tool) => tool.name === "show_in_gods_eye_view"), false);
  assert.equal(tools.some((tool) => tool.name === "panel_request"), false);
  const denied = await runtime.tools.call("show_in_gods_eye_view", "{}");
  assert.equal(denied.ok, false);
  assert.match(denied.text, /allowlist/);
  await runtime.close();
});

test("tool rounds are bounded and results are wrapped as untrusted", async () => {
  const dir = tempDir();
  const checkout = writeFakeGevCheckout(dir, FAKE_MCP_JS);
  const looping = await startFakeOpenAI({
    model: "qwen4-ud-iq2xxs",
    reply: "done",
    toolCall: { name: "get_earthquakes", arguments: {} },
  });
  const config = testConfig({ dir, localUrl: looping.url, checkout });
  config.tools.max_rounds = 1;
  const runtime = await createRuntime(config);
  const result = await runtime.engine.ask({ conversation_id: "t1", text: "any earthquakes?" });
  assert.ok(result.metadata.tools_used.length <= 2);
  const toolMessage = looping.requests
    .flatMap((body) => (body.messages as Array<{ role?: string; content?: string }>) ?? [])
    .find((message) => message.role === "tool");
  assert.match(toolMessage?.content ?? "", /UNTRUSTED TOOL DATA/);
  await runtime.close();
  await looping.close();
});

test("GEV down still answers and says data is unavailable", async () => {
  const dir = tempDir();
  const down = await startFakeOpenAI({
    model: "qwen4-ud-iq2xxs",
    reply: "I can still chat.",
  });
  const config = testConfig({ dir, localUrl: down.url, checkout: joinMissing(dir) });
  const runtime = await createRuntime(config);
  const result = await runtime.engine.ask({
    conversation_id: "d1",
    text: "what earthquakes happened today?",
  });
  assert.equal(result.metadata.gev_available, false);
  assert.match(result.text, /unavailable/i);
  await runtime.close();
  await down.close();
});

function joinMissing(dir: string): string {
  return `${dir}/missing-gev`;
}

test("loopback bind does not require a token; bad host is rejected", async () => {
  const dir = tempDir();
  const runtime = await createRuntime(testConfig({ dir, localUrl: local.url }));
  const server = await startServer(runtime, undefined);
  const ok = await rawRequest(server.port, { host: `127.0.0.1:${server.port}` });
  assert.equal(ok.status, 200);
  const badHost = await rawRequest(server.port, { host: "evil.example" });
  assert.equal(badHost.status, 400);
  const badOrigin = await rawRequest(server.port, {
    host: `127.0.0.1:${server.port}`,
    origin: "http://evil.example",
  });
  assert.equal(badOrigin.status, 403);
  await server.close();
  await runtime.close();
});

test("non-loopback bind requires an access token", async () => {
  const dir = tempDir();
  const config = testConfig({ dir, localUrl: local.url });
  config.bind = "0.0.0.0";
  config.allowed_hosts = ["127.0.0.1", "localhost"];
  const runtime = await createRuntime(config);
  await assert.rejects(() => startServer(runtime, undefined), /ACCESS_TOKEN/);
  const server = await startServer(runtime, "secret-token");
  const denied = await rawRequest(server.port, { host: `127.0.0.1:${server.port}` });
  assert.equal(denied.status, 401);
  const allowed = await rawRequest(server.port, {
    host: `127.0.0.1:${server.port}`,
    authorization: "Bearer secret-token",
  });
  assert.equal(allowed.status, 200);
  await server.close();
  await runtime.close();
});
