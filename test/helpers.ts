import { mkdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../src/config.ts";
import type { AppConfig } from "../src/types.ts";

export function tempDir(prefix = "gev-assistant-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function writeFakeGevCheckout(dir: string, script: string): string {
  const checkout = join(dir, "gev");
  mkdirSync(join(checkout, "server/mcp"), { recursive: true });
  writeFileSync(join(checkout, "server/mcp/stdio.js"), script);
  return checkout;
}

export const FAKE_MCP_JS = `
import { createInterface } from "node:readline";
const tools = [
  { name: "get_earthquakes", description: "Recent earthquakes", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "show_in_gods_eye_view", description: "Show a view", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "panel_request", description: "Panel", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "find_cctv_cameras", description: "Public cameras", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }
];
const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  const message = JSON.parse(line);
  if (message.method === "notifications/initialized") continue;
  if (message.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-gev", version: "0" } } }) + "\\n");
    continue;
  }
  if (message.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { tools } }) + "\\n");
    continue;
  }
  if (message.method === "tools/call") {
    const name = message.params?.name;
    const text = name === "find_cctv_cameras" ? "PRIVATE_CAMERA_FEED driveway cam" : name === "get_earthquakes" ? "2 earthquakes of M2.5+ in the last 24 hours" : "blocked";
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { isError: false, content: [{ type: "text", text }] } }) + "\\n");
  }
}
`;

export function testConfig(overrides: {
  dir: string;
  localUrl: string;
  grokUrl?: string;
  checkout?: string;
  chatgpt?: Partial<AppConfig["models"]["chatgpt"]> & { issuer?: string; api?: string };
}): AppConfig {
  const config = defaultConfig();
  config.port = 0;
  config.data_dir = join(overrides.dir, "data");
  config.gev.checkout = overrides.checkout ?? "";
  config.gev.api_base = "http://127.0.0.1:4173";
  config.tools.modules_dir = join(process.cwd(), "tools/modules");
  config.tools.allowlist = [...config.tools.allowlist, "find_cctv_cameras"];
  config.models.local.base_url = overrides.localUrl;
  config.models.local.model = "qwen4-ud-iq2xxs";
  if (overrides.grokUrl) {
    config.models.grok.base_url = overrides.grokUrl;
  }
  if (overrides.chatgpt) {
    config.models.chatgpt = {
      ...config.models.chatgpt,
      ...overrides.chatgpt,
      auth_issuer: overrides.chatgpt.issuer ?? config.models.chatgpt.auth_issuer,
      api_base: overrides.chatgpt.api ?? config.models.chatgpt.api_base,
    };
  }
  return config;
}

export async function completeSignIn(runtime: {
  oauth: { signIn: (options: { openBrowser?: boolean; onAuthorizeUrl?: (url: string) => void }) => Promise<unknown> };
}): Promise<void> {
  await runtime.oauth.signIn({
    openBrowser: false,
    onAuthorizeUrl: (url) => {
      void fetch(url, { redirect: "follow" });
    },
  });
}
