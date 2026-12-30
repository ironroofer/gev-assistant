import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createRuntime } from "../src/app.ts";
import { classifyGrokBotPhrase } from "../src/grok-bot/phrases.ts";
import { startServer } from "../src/server.ts";
import { startFakeOpenAI } from "./fakes/openai.ts";
import { startFakeGrokBotWebhook } from "./fakes/grok-bot-webhook.ts";
import { callReplyTool, mcpHttpCall, openMcpSession } from "./fakes/mcp-http.ts";
import { tempDir, testConfig } from "./helpers.ts";

const TOKEN = "reply-token-test";
const KEY = "webhook-key-test";

let local: Awaited<ReturnType<typeof startFakeOpenAI>>;
let grokCloud: Awaited<ReturnType<typeof startFakeOpenAI>>;

before(async () => {
  local = await startFakeOpenAI({ model: "qwen4-ud-iq2xxs", reply: "local-answer" });
  grokCloud = await startFakeOpenAI({ model: "grok-4", reply: "cloud-grok-answer" });
});

after(async () => {
  await local.close();
  await grokCloud.close();
});

function enableGrokBot(
  config: ReturnType<typeof testConfig>,
  webhookUrl: string,
  extra?: { waitMs?: number; ttlMs?: number; maxRuns?: number; maxReply?: number },
) {
  config.grok_bot.enabled = true;
  config.grok_bot.wait_ms = extra?.waitMs ?? 2000;
  config.grok_bot.request_ttl_ms = extra?.ttlMs ?? 600000;
  config.grok_bot.max_runs_per_hour = extra?.maxRuns ?? 30;
  config.grok_bot.max_reply_chars = extra?.maxReply ?? 8000;
  config.grok_bot.reply.enabled = true;
  config.grok_bot.reply.port = 0;
  config.grok_bot.reply.allowed_hosts = ["127.0.0.1", "localhost"];
  process.env.GROK_BOT_WEBHOOK_URL = webhookUrl;
  process.env.GROK_BOT_WEBHOOK_KEY = KEY;
  process.env.GROK_BOT_REPLY_TOKEN = TOKEN;
}

test("connect and disconnect phrases are recognised without treating a mention as a command", () => {
  assert.equal(classifyGrokBotPhrase("connect me to Grok Bot").kind, "connect");
  assert.equal(classifyGrokBotPhrase("Please talk to Grok Bot").kind, "connect");
  assert.equal(classifyGrokBotPhrase("disconnect").kind, "disconnect");
  assert.equal(classifyGrokBotPhrase("back to local").kind, "disconnect");
  assert.deepEqual(classifyGrokBotPhrase("ask Grok Bot what the tide is"), {
    kind: "one_off",
    text: "what the tide is",
  });
  assert.equal(classifyGrokBotPhrase("What do you think of Grok Bot?").kind, "none");
  assert.equal(classifyGrokBotPhrase("Grok Bot wrote a poem yesterday").kind, "none");
  assert.equal(classifyGrokBotPhrase("please disconnect the garden hose").kind, "none");
});

test("Grok Bot stays disabled by default and a mention uses the local model", async () => {
  const webhook = await startFakeGrokBotWebhook({ key: KEY });
  process.env.GROK_BOT_WEBHOOK_URL = webhook.url;
  process.env.GROK_BOT_WEBHOOK_KEY = KEY;
  const runtime = await createRuntime(testConfig({ dir: tempDir(), localUrl: local.url }));
  const mentioned = await runtime.engine.ask({
    conversation_id: "m1",
    text: "What do you think of Grok Bot?",
  });
  assert.equal(mentioned.metadata.adapter, "local");
  assert.equal(webhook.requests.length, 0);
  const connected = await runtime.engine.ask({
    conversation_id: "m1",
    text: "connect me to Grok Bot",
  });
  assert.match(connected.text, /not ready/);
  assert.equal(connected.metadata.grok_bot_connected, false);
  assert.equal(webhook.requests.length, 0);
  assert.equal(local.requests.length > 0, true);
  await runtime.close();
  await webhook.close();
});

test("connect hands the conversation to Grok Bot and disconnect returns locally", async () => {
  let session = "";
  let port = 0;
  const webhook = await startFakeGrokBotWebhook({
    key: KEY,
    onAccepted: async (body) => {
      const reply = await callReplyTool({
        port,
        token: TOKEN,
        sessionId: session,
        name: "deliver_grok_bot_reply",
        requestId: String(body.request_id),
        text: `grok-bot:${body.text}`,
      });
      assert.equal(reply.isError, false);
    },
  });
  const config = testConfig({ dir: tempDir(), localUrl: local.url });
  enableGrokBot(config, webhook.url);
  const beforeLocal = local.requests.length;
  const runtime = await createRuntime(config);
  port = runtime.grokBotReplyPort!;
  session = await openMcpSession(port, TOKEN);

  const connected = await runtime.engine.ask({
    conversation_id: "s1",
    text: "connect me to Grok Bot",
  });
  assert.equal(connected.metadata.route, "deterministic");
  assert.equal(connected.metadata.grok_bot_connected, true);
  assert.equal(webhook.requests.length, 0);
  assert.equal(local.requests.length, beforeLocal);

  const time = await runtime.engine.ask({ conversation_id: "s1", text: "what time is it?" });
  assert.equal(time.metadata.route, "deterministic");
  assert.equal(webhook.requests.length, 0);

  const turn = await runtime.engine.ask({ conversation_id: "s1", text: "hello from the kitchen" });
  assert.equal(turn.metadata.route, "grok_bot");
  assert.equal(turn.text, "grok-bot:hello from the kitchen");
  assert.equal(turn.metadata.grok_bot_runs.used, 1);
  const payload = webhook.requests[0].body;
  assert.equal(payload.source, "gev-assistant");
  assert.equal(payload.kind, "grok_bot_turn");
  assert.equal(payload.mode, "session");
  assert.equal(typeof payload.request_id, "string");
  assert.equal(webhook.requests[0].headers.authorization, `Bearer ${KEY}`);
  assert.equal(JSON.stringify(payload).includes(KEY), false);
  assert.equal(JSON.stringify(payload).includes(TOKEN), false);

  const forcedLocal = await runtime.engine.ask({
    conversation_id: "s1",
    text: "answer locally please",
    route: "local",
  });
  assert.equal(forcedLocal.metadata.adapter, "local");
  assert.equal(webhook.requests.length, 1);

  const disconnected = await runtime.engine.ask({ conversation_id: "s1", text: "back to local" });
  assert.equal(disconnected.metadata.grok_bot_connected, false);
  const after = await runtime.engine.ask({ conversation_id: "s1", text: "hello again" });
  assert.equal(after.metadata.adapter, "local");
  assert.equal(webhook.requests.length, 1);

  await runtime.close();
  await webhook.close();
});

test("one-off ask Grok Bot does not leave the conversation connected", async () => {
  let session = "";
  let port = 0;
  const webhook = await startFakeGrokBotWebhook({
    key: KEY,
    onAccepted: async (body) => {
      assert.equal(body.mode, "one_off");
      await callReplyTool({
        port,
        token: TOKEN,
        sessionId: session,
        name: "deliver_grok_bot_reply",
        requestId: String(body.request_id),
        text: "one-off-reply",
      });
    },
  });
  const config = testConfig({ dir: tempDir(), localUrl: local.url });
  enableGrokBot(config, webhook.url);
  const runtime = await createRuntime(config);
  port = runtime.grokBotReplyPort!;
  session = await openMcpSession(port, TOKEN);
  const result = await runtime.engine.ask({
    conversation_id: "o1",
    text: "ask Grok Bot name a colour",
  });
  assert.equal(result.text, "one-off-reply");
  assert.equal(result.metadata.grok_bot_connected, false);
  const next = await runtime.engine.ask({ conversation_id: "o1", text: "and now locally" });
  assert.equal(next.metadata.adapter, "local");
  await runtime.close();
  await webhook.close();
});

test("private content is not sent to Grok Bot unless configuration allows it", async () => {
  const webhook = await startFakeGrokBotWebhook({ key: KEY });
  const config = testConfig({ dir: tempDir(), localUrl: local.url });
  enableGrokBot(config, webhook.url);
  const runtime = await createRuntime(config);
  let runtime2: Awaited<ReturnType<typeof createRuntime>> | undefined;
  let answering: Awaited<ReturnType<typeof startFakeGrokBotWebhook>> | undefined;
  let session = "";
  let port = 0;
  let runtimeClosed = false;
  try {
    await runtime.engine.ask({ conversation_id: "p1", text: "connect me to Grok Bot" });
    const blocked = await runtime.engine.ask({
      conversation_id: "p1",
      text: "the gate code is 0000",
      private: true,
    });
    assert.match(blocked.text, /private content/);
    assert.equal(webhook.requests.length, 0);
    await runtime.close();
    runtimeClosed = true;

    answering = await startFakeGrokBotWebhook({
      key: KEY,
      onAccepted: async (body) => {
        await callReplyTool({
          port,
          token: TOKEN,
          sessionId: session,
          name: "deliver_grok_bot_reply",
          requestId: String(body.request_id),
          text: "private-ok",
        });
      },
    });
    const config2 = testConfig({ dir: tempDir(), localUrl: local.url });
    enableGrokBot(config2, answering.url);
    config2.privacy.allow_private.grok_bot = true;
    runtime2 = await createRuntime(config2);
    port = runtime2.grokBotReplyPort!;
    session = await openMcpSession(port, TOKEN);
    await runtime2.engine.ask({ conversation_id: "p3", text: "connect me to Grok Bot" });
    const sent = await runtime2.engine.ask({
      conversation_id: "p3",
      text: "the gate code is 0000",
      private: true,
    });
    assert.equal(sent.text, "private-ok");
    assert.equal(answering.requests.length, 1);
  } finally {
    if (!runtimeClosed) await runtime.close();
    if (runtime2) await runtime2.close();
    if (answering) await answering.close();
    await webhook.close();
  }
});

test("Grok Bot replies stay private and are stripped from later cloud prompts", async () => {
  let session = "";
  let port = 0;
  const webhook = await startFakeGrokBotWebhook({
    key: KEY,
    onAccepted: async (body) => {
      await callReplyTool({
        port,
        token: TOKEN,
        sessionId: session,
        name: "deliver_grok_bot_reply",
        requestId: String(body.request_id),
        text: "SECRET_GROK_BOT_REPLY",
      });
    },
  });
  const config = testConfig({ dir: tempDir(), localUrl: local.url, grokUrl: grokCloud.url });
  enableGrokBot(config, webhook.url);
  config.models.grok.enabled = true;
  config.routing.complex_target = "grok";
  config.privacy.allow_private_cloud = true;
  process.env.XAI_API_KEY = "test-grok-key";
  const runtime = await createRuntime(config);
  port = runtime.grokBotReplyPort!;
  session = await openMcpSession(port, TOKEN);
  await runtime.engine.ask({ conversation_id: "priv1", text: "ask Grok Bot tell me a secret" });
  const before = grokCloud.requests.length;
  const cloud = await runtime.engine.ask({
    conversation_id: "priv1",
    text: "hello",
    route: "complex",
  });
  assert.equal(cloud.metadata.adapter, "grok");
  const dumped = JSON.stringify(grokCloud.requests.slice(before));
  assert.equal(dumped.includes("SECRET_GROK_BOT_REPLY"), false);
  await runtime.close();
  await webhook.close();
});

test("reply listener exposes only the two MCP tools and rejects bad replies", async () => {
  const webhook = await startFakeGrokBotWebhook({ key: KEY });
  const config = testConfig({ dir: tempDir(), localUrl: local.url });
  enableGrokBot(config, webhook.url, { waitMs: 80, ttlMs: 200, maxReply: 20 });
  const runtime = await createRuntime(config);
  const port = runtime.grokBotReplyPort!;
  const chat = await startServer(runtime, undefined);
  try {

  const noAuth = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
  });
  assert.equal(noAuth.status, 401);

  const chatOnReplyPort = await fetch(`http://127.0.0.1:${port}/v1/ask`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ conversation_id: "x", text: "hello" }),
  });
  assert.equal(chatOnReplyPort.status, 404);

  const session = await openMcpSession(port, TOKEN);
  const listed = await mcpHttpCall({
    port,
    token: TOKEN,
    sessionId: session,
    body: { jsonrpc: "2.0", id: 3, method: "tools/list" },
  });
  const tools = ((listed.json as { result: { tools: Array<{ name: string }> } }).result.tools).map(
    (tool) => tool.name,
  );
  assert.equal(tools.includes("deliver_grok_bot_reply"), true);
  assert.equal(tools.includes("report_grok_bot_progress"), true);
  assert.equal(tools.includes("get_news"), true);
  assert.equal(tools.includes("show_in_gods_eye_view"), false);
  assert.equal(tools.includes("panel_request"), false);

  const get = await mcpHttpCall({
    port,
    token: TOKEN,
    sessionId: session,
    method: "GET",
    body: {},
  });
  assert.equal(get.status, 405);

  await runtime.engine.ask({ conversation_id: "r1", text: "connect me to Grok Bot" });
  const pendingAsk = runtime.engine.ask({ conversation_id: "r1", text: "please answer" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const requestId = String(webhook.requests.at(-1)?.body.request_id);
  assert.ok(requestId);

  const unknown = await callReplyTool({
    port,
    token: TOKEN,
    sessionId: session,
    name: "deliver_grok_bot_reply",
    requestId: "not-a-real-id",
    text: "nope",
  });
  assert.equal(unknown.isError, true);
  assert.match(unknown.text, /unknown/);

  const oversized = await callReplyTool({
    port,
    token: TOKEN,
    sessionId: session,
    name: "deliver_grok_bot_reply",
    requestId,
    text: "this reply is definitely too large",
  });
  assert.equal(oversized.isError, true);
  assert.match(oversized.text, /too large/);

  const progress = await callReplyTool({
    port,
    token: TOKEN,
    sessionId: session,
    name: "report_grok_bot_progress",
    requestId,
    text: "still looking",
  });
  assert.equal(progress.isError, false);
  const progressAgain = await callReplyTool({
    port,
    token: TOKEN,
    sessionId: session,
    name: "report_grok_bot_progress",
    requestId,
    text: "again",
  });
  assert.equal(progressAgain.isError, true);

  const first = await callReplyTool({
    port,
    token: TOKEN,
    sessionId: session,
    name: "deliver_grok_bot_reply",
    requestId,
    text: "short reply",
  });
  assert.equal(first.isError, false);
  const reused = await callReplyTool({
    port,
    token: TOKEN,
    sessionId: session,
    name: "deliver_grok_bot_reply",
    requestId,
    text: "second",
  });
  assert.equal(reused.isError, true);
  assert.match(reused.text, /already answered/);
  const answered = await pendingAsk;
  assert.equal(answered.text, "short reply");

  const timeoutAsk = await runtime.engine.ask({ conversation_id: "r1", text: "slow please" });
  assert.match(timeoutAsk.text, /still working/);
  assert.equal(timeoutAsk.metadata.grok_bot_pending, true);
  const lateId = String(webhook.requests.at(-1)?.body.request_id);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const expired = await callReplyTool({
    port,
    token: TOKEN,
    sessionId: session,
    name: "deliver_grok_bot_reply",
    requestId: lateId,
    text: "too late",
  });
  assert.equal(expired.isError, true);
  assert.match(expired.text, /expired/);

  const expiredTool = await mcpHttpCall({
    port,
    token: TOKEN,
    sessionId: session,
    body: {
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "get_news", arguments: { request_id: lateId, limit: 1 } },
    },
  });
  assert.equal((expiredTool.json as { result?: { isError?: boolean } }).result?.isError, true);
  } finally {
    await chat.close();
    await runtime.close();
    await webhook.close();
  }
});

test("late replies are appended and a reply that says disconnect is only text", async () => {
  const webhook = await startFakeGrokBotWebhook({ key: KEY });
  const config = testConfig({ dir: tempDir(), localUrl: local.url });
  enableGrokBot(config, webhook.url, { waitMs: 60, ttlMs: 5000 });
  const runtime = await createRuntime(config);
  const port = runtime.grokBotReplyPort!;
  const session = await openMcpSession(port, TOKEN);
  await runtime.engine.ask({ conversation_id: "late1", text: "connect me to Grok Bot" });
  const timed = await runtime.engine.ask({ conversation_id: "late1", text: "take your time" });
  assert.equal(timed.metadata.grok_bot_pending, true);
  const requestId = String(webhook.requests.at(-1)?.body.request_id);
  const delivered = await callReplyTool({
    port,
    token: TOKEN,
    sessionId: session,
    name: "deliver_grok_bot_reply",
    requestId,
    text: "disconnect",
  });
  assert.equal(delivered.isError, false);
  const view = runtime.engine.conversationView("late1");
  assert.equal(view.grok_bot_connected, true);
  assert.equal(view.messages.at(-1)?.content, "disconnect");
  assert.equal(view.messages.at(-1)?.source, "grok_bot");
  await runtime.close();
  await webhook.close();
});

test("hourly cap blocks extra runs and a failed webhook is not retried", async () => {
  let session = "";
  let port = 0;
  const webhook = await startFakeGrokBotWebhook({
    key: KEY,
    onAccepted: async (body) => {
      await callReplyTool({
        port,
        token: TOKEN,
        sessionId: session,
        name: "deliver_grok_bot_reply",
        requestId: String(body.request_id),
        text: "ok",
      });
    },
  });
  const config = testConfig({ dir: tempDir(), localUrl: local.url });
  enableGrokBot(config, webhook.url, { maxRuns: 1 });
  const runtime = await createRuntime(config);
  port = runtime.grokBotReplyPort!;
  session = await openMcpSession(port, TOKEN);
  await runtime.engine.ask({ conversation_id: "cap1", text: "connect me to Grok Bot" });
  const first = await runtime.engine.ask({ conversation_id: "cap1", text: "first" });
  assert.equal(first.text, "ok");
  const second = await runtime.engine.ask({ conversation_id: "cap1", text: "second" });
  assert.match(second.text, /hourly cap/);
  assert.equal(webhook.requests.length, 1);
  await runtime.close();
  await webhook.close();

  const failing = await startFakeGrokBotWebhook({ key: KEY, status: 500 });
  const failConfig = testConfig({ dir: tempDir(), localUrl: local.url });
  enableGrokBot(failConfig, failing.url);
  const failRuntime = await createRuntime(failConfig);
  await failRuntime.engine.ask({ conversation_id: "fail1", text: "connect me to Grok Bot" });
  const failed = await failRuntime.engine.ask({ conversation_id: "fail1", text: "hello" });
  assert.match(failed.text, /did not accept/);
  assert.equal(failing.requests.length, 1);
  assert.equal(failed.metadata.grok_bot_runs.used, 0);
  await failRuntime.close();
  await failing.close();
});

test("bounded context is included and the chat button action connects", async () => {
  let session = "";
  let port = 0;
  const webhook = await startFakeGrokBotWebhook({
    key: KEY,
    onAccepted: async (body) => {
      await callReplyTool({
        port,
        token: TOKEN,
        sessionId: session,
        name: "deliver_grok_bot_reply",
        requestId: String(body.request_id),
        text: "ctx-ok",
      });
    },
  });
  const config = testConfig({ dir: tempDir(), localUrl: local.url });
  enableGrokBot(config, webhook.url);
  config.grok_bot.max_context_messages = 2;
  const runtime = await createRuntime(config);
  const server = await startServer(runtime, undefined);
  port = runtime.grokBotReplyPort!;
  session = await openMcpSession(port, TOKEN);

  const connect = await fetch(`http://127.0.0.1:${server.port}/v1/ask`, {
    method: "POST",
    headers: { "content-type": "application/json", host: `127.0.0.1:${server.port}` },
    body: JSON.stringify({ conversation_id: "btn", grok_bot_action: "connect" }),
  });
  const connected = (await connect.json()) as { metadata: { grok_bot_connected: boolean } };
  assert.equal(connected.metadata.grok_bot_connected, true);

  await runtime.engine.ask({ conversation_id: "btn", text: "first local-looking note", route: "local" });
  await runtime.engine.ask({ conversation_id: "btn", text: "second note" });
  const payload = webhook.requests.at(-1)?.body as { context: Array<{ text: string }>; text: string };
  assert.equal(payload.text, "second note");
  assert.ok(payload.context.length <= 2);
  assert.equal(payload.context.some((item) => item.text === "second note"), false);

  const status = await fetch(`http://127.0.0.1:${server.port}/v1/status`, {
    headers: { host: `127.0.0.1:${server.port}` },
  });
  const statusBody = (await status.json()) as { grok_bot: { runs: { used: number } } };
  assert.equal(statusBody.grok_bot.runs.used, 1);

  await server.close();
  await runtime.close();
  await webhook.close();
});
