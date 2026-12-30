import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createRuntime } from "../src/app.ts";
import { decideRoute } from "../src/router.ts";
import { startFakeOpenAI } from "./fakes/openai.ts";
import { FAKE_MCP_JS, tempDir, testConfig, writeFakeGevCheckout } from "./helpers.ts";

const dir = tempDir();
let local: Awaited<ReturnType<typeof startFakeOpenAI>>;
let grok: Awaited<ReturnType<typeof startFakeOpenAI>>;

before(async () => {
  local = await startFakeOpenAI({ model: "qwen4-ud-iq2xxs", reply: "local-answer" });
  grok = await startFakeOpenAI({ model: "grok-4", reply: "grok-answer" });
});

after(async () => {
  await local.close();
  await grok.close();
});

test("deterministic time does not call a model", async () => {
  const checkout = writeFakeGevCheckout(dir, FAKE_MCP_JS);
  const runtime = await createRuntime(testConfig({ dir, localUrl: local.url, checkout }));
  const result = await runtime.engine.ask({ conversation_id: "c1", text: "what time is it?" });
  assert.equal(result.metadata.route, "deterministic");
  assert.match(result.text, /UTC/);
  assert.equal(local.requests.length, 0);
  await runtime.close();
});

test("everyday request uses local model and thinking off", async () => {
  const beforeCount = local.requests.length;
  const runtime = await createRuntime(testConfig({ dir: tempDir(), localUrl: local.url }));
  const result = await runtime.engine.ask({ conversation_id: "c2", text: "hello there" });
  assert.equal(result.metadata.route, "local");
  assert.equal(result.metadata.adapter, "local");
  assert.equal(result.text, "local-answer");
  const body = local.requests[beforeCount];
  assert.equal((body.chat_template_kwargs as { enable_thinking: boolean }).enable_thinking, false);
  assert.equal(body.reasoning_effort, "none");
  await runtime.close();
});

test("complex request turns thinking on", async () => {
  const runtime = await createRuntime(testConfig({ dir: tempDir(), localUrl: local.url }));
  const result = await runtime.engine.ask({
    conversation_id: "c3",
    text: "Analyze and compare these two architecture tradeoffs in depth.",
  });
  assert.equal(result.metadata.intended_route, "complex");
  assert.equal(result.metadata.thinking, true);
  const body = local.requests.at(-1)!;
  assert.equal((body.chat_template_kwargs as { enable_thinking: boolean }).enable_thinking, true);
  await runtime.close();
});

test("forced route overrides classification", async () => {
  const runtime = await createRuntime(testConfig({ dir: tempDir(), localUrl: local.url }));
  const result = await runtime.engine.ask({
    conversation_id: "c4",
    text: "hello there",
    route: "complex",
  });
  assert.equal(result.metadata.intended_route, "complex");
  assert.match(result.metadata.reason, /forced route complex/);
  await runtime.close();
});

test("disabled grok falls back to local and says so", async () => {
  const config = testConfig({ dir: tempDir(), localUrl: local.url, grokUrl: grok.url });
  config.routing.complex_target = "grok";
  config.models.grok.enabled = false;
  const runtime = await createRuntime(config);
  const result = await runtime.engine.ask({
    conversation_id: "c5",
    text: "hello",
    route: "complex",
  });
  assert.equal(result.metadata.adapter, "local");
  assert.equal(result.metadata.fallback?.from, "grok");
  assert.match(result.metadata.reason, /fell back to local/);
  assert.equal(grok.requests.length, 0);
  await runtime.close();
});

test("routing decisions are explainable without a model", () => {
  const config = testConfig({ dir: tempDir(), localUrl: "http://127.0.0.1:9/v1" });
  assert.equal(decideRoute("status", "auto", config).route, "deterministic");
  assert.equal(decideRoute("please give me a second opinion", "auto", config).route, "second_opinion");
  assert.equal(decideRoute("hi", "local", config).forced, true);
});
