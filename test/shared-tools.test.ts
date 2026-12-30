import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRuntime } from "../src/app.ts";
import { startFakeOpenAI } from "./fakes/openai.ts";
import { startFakeGrokBotWebhook } from "./fakes/grok-bot-webhook.ts";
import { callReplyTool, mcpHttpCall, openMcpSession } from "./fakes/mcp-http.ts";
import { startFakeSiwc } from "./fakes/siwc.ts";
import {
  completeSignIn,
  FAKE_MCP_JS,
  tempDir,
  testConfig,
  writeFakeGevCheckout,
} from "./helpers.ts";

const TOKEN = "reply-token-test";
const KEY = "webhook-key-test";

function toolText(body: Record<string, unknown> | undefined): string {
  const messages = (body?.messages as Array<{ role?: string; content?: string }>) ?? [];
  return messages.find((message) => message.role === "tool")?.content ?? "";
}

function toolNames(body: Record<string, unknown> | undefined): string[] {
  const tools = (body?.tools as Array<{ function?: { name?: string }; name?: string }>) ?? [];
  return tools.map((tool) => tool.function?.name || tool.name || "").filter(Boolean).sort();
}

after(() => {
  delete process.env.GROK_BOT_WEBHOOK_URL;
  delete process.env.GROK_BOT_WEBHOOK_KEY;
  delete process.env.GROK_BOT_REPLY_TOKEN;
  delete process.env.XAI_API_KEY;
});

test("each adapter type gets the same allowlisted tool list and cached result", async () => {
  const dir = tempDir();
  const checkout = writeFakeGevCheckout(dir, FAKE_MCP_JS);
  const local = await startFakeOpenAI({
    model: "qwen4-ud-iq2xxs",
    reply: "local-answer",
    toolCall: { name: "get_earthquakes", arguments: {} },
  });
  const grok = await startFakeOpenAI({
    model: "grok-4",
    reply: "grok-answer",
    toolCall: { name: "get_earthquakes", arguments: {} },
  });
  const siwc = await startFakeSiwc({
    toolCall: { name: "get_earthquakes", arguments: {} },
  });
  const webhook = await startFakeGrokBotWebhook({ key: KEY });

  const config = testConfig({
    dir,
    localUrl: local.url,
    grokUrl: grok.url,
    checkout,
    chatgpt: { enabled: true, issuer: siwc.issuer, api: siwc.apiBase },
  });
  config.models.grok.enabled = true;
  config.models.chatgpt.enabled = true;
  config.routing.complex_target = "grok";
  config.tools.cache_ttl_ms = 60000;
  config.grok_bot.enabled = true;
  config.grok_bot.wait_ms = 40;
  config.grok_bot.reply.enabled = true;
  config.grok_bot.reply.port = 0;
  process.env.XAI_API_KEY = "test-grok-key";
  process.env.GROK_BOT_WEBHOOK_URL = webhook.url;
  process.env.GROK_BOT_WEBHOOK_KEY = KEY;
  process.env.GROK_BOT_REPLY_TOKEN = TOKEN;

  const runtime = await createRuntime(config);
  await completeSignIn(runtime);

  const localAsk = await runtime.engine.ask({
    conversation_id: "tools-local",
    text: "any earthquakes?",
    route: "local",
  });
  const grokAsk = await runtime.engine.ask({
    conversation_id: "tools-grok",
    text: "any earthquakes?",
    route: "complex",
  });
  config.routing.complex_target = "chatgpt";
  const chatgptAsk = await runtime.engine.ask({
    conversation_id: "tools-chatgpt",
    text: "any earthquakes?",
    route: "complex",
  });

  const localTools = toolNames(local.requests[0]);
  const grokTools = toolNames(grok.requests[0]);
  const chatgptBody = siwc.requests.find((item) => item.path === "/v1/responses")?.body as
    | Record<string, unknown>
    | undefined;
  const chatgptTools = toolNames(chatgptBody);
  const publicLocal = localTools.filter((name) => name !== "find_cctv_cameras");
  assert.deepEqual(publicLocal, grokTools);
  assert.deepEqual(publicLocal, chatgptTools);
  assert.equal(localTools.includes("find_cctv_cameras"), true);
  assert.equal(grokTools.includes("find_cctv_cameras"), false);
  assert.equal(localTools.includes("get_earthquakes"), true);
  assert.equal(localTools.includes("get_news"), true);
  assert.equal(localTools.includes("get_local_dispatch"), true);
  assert.equal(localTools.includes("get_nws_alerts"), true);
  assert.equal(localTools.includes("get_ipaws_archive"), true);

  const localResult = toolText(local.requests[1]);
  const grokResult = toolText(grok.requests[1]);
  const chatgptFollow = siwc.requests.filter((item) => item.path === "/v1/responses")[1]?.body as
    | { input?: Array<{ type?: string; output?: string }> }
    | undefined;
  const chatgptResult =
    chatgptFollow?.input?.find((item) => item.type === "function_call_output")?.output ?? "";
  assert.match(localResult, /2 earthquakes/);
  assert.match(localResult, /source: gev/);
  assert.match(localResult, /fetched_at:/);
  assert.match(localResult, /data_time:/);
  assert.equal(grokResult, localResult.replace("cached: false", "cached: true"));
  assert.equal(chatgptResult, localResult.replace("cached: false", "cached: true"));

  await runtime.engine.ask({ conversation_id: "tools-bot", text: "connect me to Grok Bot" });
  const pending = runtime.engine.ask({ conversation_id: "tools-bot", text: "any earthquakes?" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const requestId = String(webhook.requests.at(-1)?.body.request_id);
  const port = runtime.grokBotReplyPort!;
  const session = await openMcpSession(port, TOKEN);
  const listed = await mcpHttpCall({
    port,
    token: TOKEN,
    sessionId: session,
    body: { jsonrpc: "2.0", id: 4, method: "tools/list" },
  });
  const botTools = (
    (listed.json as { result: { tools: Array<{ name: string }> } }).result.tools
  )
    .map((tool) => tool.name)
    .filter((name) => name !== "deliver_grok_bot_reply" && name !== "report_grok_bot_progress")
    .sort();
  assert.deepEqual(botTools, grokTools);

  const botCall = await mcpHttpCall({
    port,
    token: TOKEN,
    sessionId: session,
    body: {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "get_earthquakes", arguments: { request_id: requestId } },
    },
  });
  const botText =
    (botCall.json as { result?: { content?: Array<{ text?: string }> } }).result?.content?.[0]?.text ??
    "";
  assert.equal(botText, localResult.replace("cached: false", "cached: true"));

  const unbound = await mcpHttpCall({
    port,
    token: TOKEN,
    sessionId: session,
    body: {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "get_earthquakes", arguments: {} },
    },
  });
  assert.equal(
    (unbound.json as { result?: { isError?: boolean } }).result?.isError,
    true,
  );

  await callReplyTool({
    port,
    token: TOKEN,
    sessionId: session,
    name: "deliver_grok_bot_reply",
    requestId,
    text: "done",
  });
  await pending;

  assert.equal(localAsk.metadata.tools_used.includes("get_earthquakes"), true);
  assert.equal(grokAsk.metadata.adapter, "grok");
  assert.equal(chatgptAsk.metadata.adapter, "chatgpt");

  await runtime.close();
  await local.close();
  await grok.close();
  await siwc.close();
  await webhook.close();
});

test("privacy permissions differ per destination", async () => {
  const dir = tempDir();
  const checkout = writeFakeGevCheckout(dir, FAKE_MCP_JS);
  const local = await startFakeOpenAI({ model: "qwen4-ud-iq2xxs", reply: "local-answer" });
  const config = testConfig({ dir, localUrl: local.url, checkout });
  config.privacy.allow_private.grok_bot = true;
  config.privacy.allow_private.chatgpt = false;
  config.privacy.allow_private.grok = false;
  const runtime = await createRuntime(config);

  const localTools = (await runtime.tools.listForModel("local")).map((tool) => tool.name);
  const chatgptTools = (await runtime.tools.listForModel("chatgpt")).map((tool) => tool.name);
  const grokTools = (await runtime.tools.listForModel("grok")).map((tool) => tool.name);
  const botTools = (await runtime.tools.listForModel("grok_bot")).map((tool) => tool.name);
  assert.equal(localTools.includes("find_cctv_cameras"), true);
  assert.equal(botTools.includes("find_cctv_cameras"), true);
  assert.equal(chatgptTools.includes("find_cctv_cameras"), false);
  assert.equal(grokTools.includes("find_cctv_cameras"), false);

  const allowed = await runtime.tools.call("find_cctv_cameras", "{}", "grok_bot");
  const denied = await runtime.tools.call("find_cctv_cameras", "{}", "chatgpt");
  assert.equal(allowed.ok, true);
  assert.match(allowed.text, /PRIVATE_CAMERA_FEED/);
  assert.equal(denied.ok, false);
  assert.match(denied.text, /not allowed for chatgpt/);
  assert.equal(denied.text.includes("PRIVATE_CAMERA_FEED"), false);

  await runtime.close();
  await local.close();
});

test("a repeated public lookup returns the cached result with the same data time", async () => {
  const dir = tempDir();
  const checkout = writeFakeGevCheckout(dir, FAKE_MCP_JS);
  const local = await startFakeOpenAI({ model: "qwen4-ud-iq2xxs", reply: "local-answer" });
  const config = testConfig({ dir, localUrl: local.url, checkout });
  config.tools.cache_ttl_ms = 60000;
  const runtime = await createRuntime(config);
  const first = await runtime.tools.call("get_earthquakes", "{}", "local");
  const second = await runtime.tools.call("get_earthquakes", "{}", "grok");
  assert.equal(first.cached, false);
  assert.equal(second.cached, true);
  assert.equal(second.fetched_at, first.fetched_at);
  assert.equal(second.data_time, first.data_time);
  assert.match(second.text, /source: gev/);
  await runtime.close();
  await local.close();
});
