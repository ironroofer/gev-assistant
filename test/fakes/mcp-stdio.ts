import { createInterface } from "node:readline";

const tools = [
  {
    name: "get_earthquakes",
    description: "Recent earthquakes",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "show_in_gods_eye_view",
    description: "Show a view",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "find_cctv_cameras",
    description: "Public cameras",
    inputSchema: { type: "object", properties: { area: { type: "string" } } },
    annotations: { readOnlyHint: true },
  },
];

const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  const message = JSON.parse(line) as { id?: number; method?: string; params?: { name?: string } };
  if (message.method === "notifications/initialized") continue;
  if (message.method === "initialize") {
    process.stdout.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "fake-gev", version: "0" },
        },
      })}\n`,
    );
    continue;
  }
  if (message.method === "tools/list") {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { tools } })}\n`);
    continue;
  }
  if (message.method === "tools/call") {
    const name = message.params?.name;
    const text =
      name === "find_cctv_cameras"
        ? "PRIVATE_CAMERA_FEED driveway cam"
        : name === "get_earthquakes"
          ? "2 earthquakes of M2.5+ in the last 24 hours"
          : "not allowed";
    process.stdout.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          isError: false,
          content: [{ type: "text", text }],
        },
      })}\n`,
    );
  }
}
