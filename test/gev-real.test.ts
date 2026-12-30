import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { McpClient } from "../src/tools/mcp-client.ts";

const checkout = process.env.GEV_TEST_CHECKOUT ?? "";
const apiBase = "http://127.0.0.1:4173";

test("real GEV v0.4.0 MCP lists tools and returns earthquakes", { skip: process.env.GEV_LIVE_TESTS === "1" && checkout && existsSync(checkout) ? false : "live GEV test; set GEV_LIVE_TESTS=1 and GEV_TEST_CHECKOUT" }, async () => {
  const health = await fetch(`${apiBase}/`).catch(() => null);
  if (!health?.ok) {
    assert.fail("GEV app is not running on 4173");
  }
  const mcp = new McpClient({
    checkout,
    apiBase,
    node: "node",
    timeoutMs: 20000,
  });
  try {
    const ready = await mcp.ensure();
    assert.equal(ready, true);
    const tools = await mcp.listTools();
    assert.ok(tools.length >= 20);
    assert.ok(tools.some((tool) => tool.name === "get_earthquakes"));
    assert.ok(tools.some((tool) => tool.name === "show_in_gods_eye_view"));
    const result = await mcp.callTool("get_earthquakes", {});
    assert.equal(result.isError, false);
    assert.match(result.text, /earthquake/i);
  } finally {
    await mcp.close();
  }
});
