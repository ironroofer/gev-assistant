import { loadConfig } from "./config.ts";
import { createRuntime } from "./app.ts";
import { fetchWithTimeout, joinUrl } from "./http-util.ts";

export async function runSmoke(configFile: string): Promise<void> {
  const config = loadConfig(configFile);
  const runtime = await createRuntime(config);
  const report: Record<string, unknown> = {};
  try {
    const modelStarted = Date.now();
    const models = await fetchWithTimeout(joinUrl(config.models.local.base_url, "models"), {}, 8000);
    report.local_model = {
      ok: models.ok,
      status: models.status,
      latency_ms: Date.now() - modelStarted,
    };

    const toolStarted = Date.now();
    const gevReady = await runtime.tools.mcp.ensure();
    let toolOk = false;
    let toolSummary = "GEV MCP unavailable";
    if (gevReady) {
      const listed = await runtime.tools.mcp.listTools();
      const result = await runtime.tools.mcp.callTool("get_earthquakes", {});
      toolOk = !result.isError;
      toolSummary = result.text.slice(0, 200);
      report.gev = {
        ok: toolOk,
        tools: listed.length,
        latency_ms: Date.now() - toolStarted,
        summary: toolSummary,
      };
    } else {
      report.gev = { ok: false, latency_ms: Date.now() - toolStarted, summary: toolSummary };
    }

    const askStarted = Date.now();
    const answer = await runtime.engine.ask({
      conversation_id: "smoke",
      text: "In one short sentence, say hello and name the model answering.",
      route: "local",
    });
    report.end_to_end = {
      ok: Boolean(answer.text),
      latency_ms: Date.now() - askStarted,
      adapter: answer.metadata.adapter,
      model: answer.metadata.model,
      route: answer.metadata.route,
    };

    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!models.ok || !toolOk || !answer.text) process.exitCode = 1;
  } finally {
    await runtime.close();
  }
}
