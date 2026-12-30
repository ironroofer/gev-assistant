import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createRuntime } from "../src/app.ts";
import { startFakeOpenAI } from "./fakes/openai.ts";
import { startFakeSiwc } from "./fakes/siwc.ts";
import { completeSignIn, tempDir, testConfig } from "./helpers.ts";

const local = await startFakeOpenAI({ model: "qwen4-ud-iq2xxs", reply: "local-answer" });

after(async () => {
  await local.close();
});

async function signedRuntime(siwc: Awaited<ReturnType<typeof startFakeSiwc>>, extra?: { enabled?: boolean }) {
  const dir = tempDir();
  const config = testConfig({
    dir,
    localUrl: local.url,
    chatgpt: {
      enabled: extra?.enabled ?? true,
      issuer: siwc.issuer,
      api: siwc.apiBase,
      preferred_model: "gpt-6.3-astra",
    },
  });
  config.models.chatgpt.enabled = extra?.enabled ?? true;
  config.routing.complex_target = "chatgpt";
  config.routing.second_opinion_target = "chatgpt";
  const runtime = await createRuntime(config);
  await completeSignIn(runtime);
  return { runtime, dir, config };
}

test("ChatGPT plan adapter stays inactive until enable flag and sign-in", async () => {
  const siwc = await startFakeSiwc();
  const dir = tempDir();
  const config = testConfig({
    dir,
    localUrl: local.url,
    chatgpt: { enabled: false, issuer: siwc.issuer, api: siwc.apiBase },
  });
  const runtime = await createRuntime(config);
  const status = await runtime.adapters.chatgpt.status();
  assert.equal(status.ready, false);
  const result = await runtime.engine.ask({
    conversation_id: "c1",
    text: "hello",
    route: "second_opinion",
  });
  assert.equal(result.metadata.adapter, "local");
  assert.match(result.metadata.fallback?.reason ?? "", /disabled/);
  await runtime.close();
  await siwc.close();
});

test("signed-in ChatGPT plan answers second_opinion and tracks request counts", async () => {
  const siwc = await startFakeSiwc();
  const { runtime, dir } = await signedRuntime(siwc);
  const creds = runtime.store.load();
  assert.ok(creds);
  const mode = statSync(join(dir, "data", "chatgpt-credentials.json")).mode & 0o777;
  assert.equal(mode, 0o600);
  const result = await runtime.engine.ask({
    conversation_id: "c2",
    text: "hello",
    route: "second_opinion",
  });
  assert.equal(result.metadata.adapter, "chatgpt");
  assert.equal(result.text, "chatgpt-plan-answer");
  assert.equal(result.metadata.cloud_cost.plan_requests, 1);
  assert.equal(result.metadata.cloud_cost.usd, 0);
  const responseReq = siwc.requests.find((item) => item.path === "/v1/responses");
  assert.equal((responseReq?.body as { store: boolean }).store, false);
  assert.equal((responseReq?.body as { stream: boolean }).stream, true);
  await runtime.close();
  await siwc.close();
});

test("expired access token is refreshed", async () => {
  const siwc = await startFakeSiwc({ expireAccess: true });
  const { runtime } = await signedRuntime(siwc);
  const creds = runtime.store.load()!;
  runtime.store.save({ ...creds, expires_at: Math.floor(Date.now() / 1000) - 10 });
  const token = await runtime.oauth.getAccessToken();
  assert.match(token, /^access-/);
  const refreshed = runtime.store.load()!;
  assert.notEqual(refreshed.refresh_token, creds.refresh_token);
  await runtime.close();
  await siwc.close();
});

test("plan limit falls back to local and never uses a paid API key", async () => {
  const siwc = await startFakeSiwc({ planLimit: true });
  const { runtime } = await signedRuntime(siwc);
  process.env.THIRD_MODEL_API_KEY = "should-not-be-used";
  const result = await runtime.engine.ask({
    conversation_id: "c3",
    text: "hello",
    route: "second_opinion",
  });
  assert.equal(result.metadata.adapter, "local");
  assert.match(result.metadata.fallback?.reason ?? "", /subscription_sharing_usage_limit_exceeded/);
  assert.match(result.text, /local-answer|Fell back/);
  await runtime.close();
  await siwc.close();
});

test("stream that ends early falls back to local", async () => {
  const siwc = await startFakeSiwc({ earlyStreamEnd: true });
  const { runtime } = await signedRuntime(siwc);
  const result = await runtime.engine.ask({
    conversation_id: "c4",
    text: "hello",
    route: "second_opinion",
  });
  assert.equal(result.metadata.adapter, "local");
  assert.match(result.metadata.fallback?.reason ?? "", /response.completed/);
  await runtime.close();
  await siwc.close();
});

test("missing preferred model is reported and not substituted", async () => {
  const siwc = await startFakeSiwc({
    models: [{ slug: "gpt-6.1-sol", display_name: "Sol", visibility: "list" }],
  });
  const { runtime } = await signedRuntime(siwc);
  const status = await runtime.adapters.chatgpt.status();
  assert.equal(status.ready, false);
  assert.match(status.reason, /gpt-6.3-astra/);
  assert.match(status.reason, /gpt-6.1-sol/);
  const result = await runtime.engine.ask({
    conversation_id: "c5",
    text: "hello",
    route: "second_opinion",
  });
  assert.equal(result.metadata.adapter, "local");
  await runtime.close();
  await siwc.close();
});

test("private history is not sent to the ChatGPT plan adapter", async () => {
  const siwc = await startFakeSiwc();
  const { runtime } = await signedRuntime(siwc);
  await runtime.engine.ask({
    conversation_id: "c6",
    text: "the wifi password is hunter2",
    private: true,
    route: "local",
  });
  const before = siwc.requests.filter((item) => item.path === "/v1/responses").length;
  const result = await runtime.engine.ask({
    conversation_id: "c6",
    text: "hello again",
    route: "second_opinion",
  });
  assert.equal(result.metadata.adapter, "local");
  assert.equal(siwc.requests.filter((item) => item.path === "/v1/responses").length, before);
  await runtime.close();
  await siwc.close();
});
