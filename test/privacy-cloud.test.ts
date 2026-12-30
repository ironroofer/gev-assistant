import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRuntime } from "../src/app.ts";
import { SpendTracker } from "../src/spend.ts";
import { startFakeOpenAI } from "./fakes/openai.ts";
import { FAKE_MCP_JS, tempDir, testConfig, writeFakeGevCheckout } from "./helpers.ts";

let local: Awaited<ReturnType<typeof startFakeOpenAI>>;
let grok: Awaited<ReturnType<typeof startFakeOpenAI>>;

before(async () => {
  local = await startFakeOpenAI({
    model: "qwen4-ud-iq2xxs",
    reply: "local-answer",
    toolCall: { name: "find_cctv_cameras", arguments: {} },
  });
  grok = await startFakeOpenAI({ model: "grok-4", reply: "grok-answer" });
});

after(async () => {
  await local.close();
  await grok.close();
});

test("private request never reaches a cloud adapter", async () => {
  const dir = tempDir();
  const config = testConfig({ dir, localUrl: local.url, grokUrl: grok.url });
  config.models.grok.enabled = true;
  config.routing.complex_target = "grok";
  process.env.XAI_API_KEY = "test-grok-key";
  const runtime = await createRuntime(config);
  const result = await runtime.engine.ask({
    conversation_id: "p1",
    text: "analyze this private home note",
    route: "complex",
    private: true,
  });
  assert.equal(result.metadata.adapter, "local");
  assert.match(result.metadata.fallback?.reason ?? "", /private content/);
  assert.equal(grok.requests.length, 0);
  await runtime.close();
});

test("private content already in history is stripped from later cloud calls", async () => {
  const dir = tempDir();
  const config = testConfig({ dir, localUrl: local.url, grokUrl: grok.url });
  config.models.grok.enabled = true;
  config.routing.second_opinion_target = "grok";
  process.env.XAI_API_KEY = "test-grok-key";
  const runtime = await createRuntime(config);
  try {
    await runtime.engine.ask({
      conversation_id: "p2",
      text: "remember the gate code is 0000",
      private: true,
      route: "local",
    });
    const before = grok.requests.length;
    const result = await runtime.engine.ask({
      conversation_id: "p2",
      text: "please give me a second opinion",
      route: "second_opinion",
    });
    assert.equal(result.metadata.adapter, "local");
    assert.equal(grok.requests.length, before);
    assert.match(result.metadata.fallback?.reason ?? "", /private content/);
    assert.equal(JSON.stringify(grok.requests).includes("gate code"), false);
  } finally {
    await runtime.close();
  }
});

test("spend cap fails closed and falls back to local", async () => {
  const dir = tempDir();
  const config = testConfig({ dir, localUrl: local.url, grokUrl: grok.url });
  config.models.grok.enabled = true;
  config.models.grok.monthly_spend_cap_usd = 0.0000001;
  config.routing.complex_target = "grok";
  process.env.XAI_API_KEY = "test-grok-key";
  const spend = new SpendTracker(config.data_dir);
  spend.addApiSpend("grok", 1);
  const runtime = await createRuntime(config);
  const before = grok.requests.length;
  const result = await runtime.engine.ask({
    conversation_id: "s1",
    text: "hello",
    route: "complex",
  });
  assert.equal(result.metadata.adapter, "local");
  assert.match(result.metadata.fallback?.reason ?? "", /spend cap/);
  assert.equal(grok.requests.length, before);
  await runtime.close();
});

test("enabled grok with key can answer when privacy allows", async () => {
  const dir = tempDir();
  const config = testConfig({ dir, localUrl: local.url, grokUrl: grok.url });
  config.models.grok.enabled = true;
  config.routing.complex_target = "grok";
  process.env.XAI_API_KEY = "test-grok-key";
  const runtime = await createRuntime(config);
  const result = await runtime.engine.ask({
    conversation_id: "g1",
    text: "hello",
    route: "complex",
  });
  assert.equal(result.metadata.adapter, "grok");
  assert.equal(result.text, "grok-answer");
  assert.ok(result.metadata.cloud_cost.usd > 0);
  await runtime.close();
});

test("corrupt spend ledger fails closed", () => {
  const dir = tempDir();
  const data = join(dir, "data");
  writeFileSync(join(dir, "placeholder"), "");
  const tracker = new SpendTracker(data);
  tracker.addApiSpend("grok", 0.1);
  writeFileSync(join(data, "spend.json"), "{not json");
  assert.throws(() => tracker.snapshot("grok"), /unreadable/);
});
