import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { OpenAICompatAdapter } from "../src/adapters/openai-compat.ts";
import { loadConfig } from "../src/config.ts";

function cert(dir: string, name: string): { key: string; crt: string } {
  const key = join(dir, name + ".key");
  const crt = join(dir, name + ".crt");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
    "-keyout", key, "-out", crt, "-days", "2", "-subj", "/CN=relay-test",
    "-addext", "subjectAltName=IP:127.0.0.1",
  ], { stdio: "ignore" });
  return { key: readFileSync(key, "utf8"), crt: readFileSync(crt, "utf8") };
}

test("local adapter sends the relay token and accepts only the pinned certificate", async () => {
  const dir = mkdtempSync(join(tmpdir(), "relay-client-"));
  const good = cert(dir, "good");
  const other = cert(dir, "other");
  const tokenPath = join(dir, "token");
  writeFileSync(tokenPath, "test-token-value\n");
  chmodSync(tokenPath, 0o600);
  const pinPath = join(dir, "pin.crt");
  writeFileSync(pinPath, good.crt);

  const seen: Array<string | undefined> = [];
  const server = createServer({ key: good.key, cert: good.crt }, (req, res) => {
    seen.push(req.headers.authorization);
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({ data: [{ id: "qwen4-ud-iq2xxs" }] }));
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body);
      if (parsed.stream) {
        res.setHeader("content-type", "text/event-stream");
        res.write('data: {"choices":[{"delta":{"content":"hel"}}]}\n\n');
        res.write('data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n');
        res.end("data: [DONE]\n\n");
        return;
      }
      res.end(JSON.stringify({ model: parsed.model, choices: [{ message: { content: "hello" } }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;

  const base = {
    enabled: true,
    kind: "openai_compatible" as const,
    base_url: "https://127.0.0.1:" + port + "/v1",
    model: "qwen4-ud-iq2xxs",
    timeout_ms: 5000,
    token_file: tokenPath,
    pinned_cert_file: pinPath,
  };
  try {
    const adapter = new OpenAICompatAdapter({ id: "local", cloud: false, config: base });
    assert.equal((await adapter.status()).ready, true);
    const plain = await adapter.complete({ messages: [{ role: "user", content: "hi" }], tools: [], thinking: false, stream: false });
    assert.equal(plain.text, "hello");
    const streamed = await adapter.complete({ messages: [{ role: "user", content: "hi" }], tools: [], thinking: false, stream: true });
    assert.equal(streamed.text, "hello");
    assert.deepEqual(seen, ["Bearer test-token-value", "Bearer test-token-value", "Bearer test-token-value"]);

    const wrongPin = join(dir, "wrong.crt");
    writeFileSync(wrongPin, other.crt);
    const pinned = new OpenAICompatAdapter({ id: "local", cloud: false, config: { ...base, pinned_cert_file: wrongPin } });
    assert.equal((await pinned.status()).ready, false);
    await assert.rejects(
      pinned.complete({ messages: [{ role: "user", content: "hi" }], tools: [], thinking: false, stream: false }),
    );

    const unpinned = new OpenAICompatAdapter({ id: "local", cloud: false, config: { ...base, pinned_cert_file: undefined } });
    assert.equal((await unpinned.status()).ready, false);
  } finally {
    server.close();
  }
});

test("config resolves relay token and certificate paths relative to the config file", () => {
  const dir = mkdtempSync(join(tmpdir(), "relay-config-"));
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify({ models: { local: { token_file: "relay-token", pinned_cert_file: "relay.crt" } } }));
  const config = loadConfig(file);
  assert.equal(config.models.local.token_file, join(dir, "relay-token"));
  assert.equal(config.models.local.pinned_cert_file, join(dir, "relay.crt"));
  assert.equal(config.models.grok.token_file, undefined);
});
