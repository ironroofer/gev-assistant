import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { createRuntime } from "../src/app.ts";
import { startServer } from "../src/server.ts";
import { cleanTranscript, inspectWav, isLoopbackUrl } from "../src/voice/whisper.ts";
import { startFakeOpenAI } from "./fakes/openai.ts";
import { tempDir, testConfig } from "./helpers.ts";

function makeWav(seconds: number, amplitude = 0.25, sampleRate = 16000): Buffer {
  const samples = Math.floor(seconds * sampleRate);
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const val = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude;
    buf.writeInt16LE(Math.round(val * 32767), 44 + i * 2);
  }
  return buf;
}

test("WAV inspection validates 16 kHz mono PCM and detects silence", () => {
  const good = inspectWav(makeWav(1.0, 0.2));
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.info.sampleRate, 16000);
    assert.ok(good.info.rms > 0.1);
  }
  const badRate = inspectWav(makeWav(1.0, 0.2, 44100));
  assert.equal(badRate.ok, false);
  assert.equal(cleanTranscript("  [BLANK_AUDIO]  "), "");
  assert.equal(cleanTranscript(" Jarvis, what is the weather? "), "Jarvis, what is the weather?");
  assert.equal(isLoopbackUrl("http://127.0.0.1:8178"), true);
  assert.equal(isLoopbackUrl("http://192.0.2.10:8178"), false);
});

test("POST /v1/transcribe forwards WAV + prompt to loopback whisper, handles silence and length limits", async () => {
  let receivedBody = "";
  let calls = 0;
  const fakeWhisper = createServer((req, res) => {
    if (req.method === "GET") {
      res.writeHead(200);
      res.end("ok");
      return;
    }
    calls += 1;
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => {
      receivedBody = Buffer.concat(chunks).toString("latin1");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ text: " Jarvis, check Cuba news.\n" }));
    });
  });
  await new Promise<void>((resolve) => fakeWhisper.listen(0, "127.0.0.1", resolve));
  const wPort = (fakeWhisper.address() as { port: number }).port;

  const fakeModel = await startFakeOpenAI({ model: "qwen4-ud-iq2xxs", reply: "ok" });
  const cfg = testConfig({ dir: tempDir(), localUrl: fakeModel.url });
  cfg.voice.enabled = true;
  cfg.voice.whisper_url = `http://127.0.0.1:${wPort}`;
  cfg.voice.max_clip_seconds = 5;
  cfg.voice.max_bytes = 200_000;
  const runtime = await createRuntime(cfg);
  const server = await startServer(runtime, undefined);

  try {
    // 1. Silent clip short-circuits without calling Whisper
    const silentRes = await fetch(`http://127.0.0.1:${server.port}/v1/transcribe`, {
      method: "POST",
      headers: { "content-type": "audio/wav" },
      body: makeWav(1.0, 0),
    });
    assert.equal(silentRes.status, 200);
    const silentJson = (await silentRes.json()) as { silent: boolean; text: string };
    assert.equal(silentJson.silent, true);
    assert.equal(silentJson.text, "");
    assert.equal(calls, 0);

    // 2. Non-silent speech calls Whisper with prompt bias
    const speechRes = await fetch(`http://127.0.0.1:${server.port}/v1/transcribe`, {
      method: "POST",
      headers: { "content-type": "audio/wav" },
      body: makeWav(1.0, 0.25),
    });
    assert.equal(speechRes.status, 200);
    const speechJson = (await speechRes.json()) as { silent: boolean; text: string };
    assert.equal(speechJson.silent, false);
    assert.equal(speechJson.text, "Jarvis, check Cuba news.");
    assert.equal(calls, 1);
    assert.match(receivedBody, /Jarvis/);

    // 3. Over-limit clip rejected with 413
    const tooLong = await fetch(`http://127.0.0.1:${server.port}/v1/transcribe`, {
      method: "POST",
      headers: { "content-type": "audio/wav" },
      body: makeWav(8.0, 0.25),
    });
    assert.equal(tooLong.status, 413);

    // 4. Status exposes voice readiness
    const st = (await (await fetch(`http://127.0.0.1:${server.port}/v1/status`)).json()) as {
      voice: { enabled: boolean; ready: boolean };
    };
    assert.equal(st.voice.enabled, true);
    assert.equal(st.voice.ready, true);
  } finally {
    await server.close();
    await runtime.close();
    await fakeModel.close();
    fakeWhisper.close();
  }
});
