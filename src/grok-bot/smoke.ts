import { loadConfig } from "../config.ts";
import { createRuntime } from "../app.ts";
import { isLoopbackBind } from "../config.ts";

export async function runGrokBotSmoke(configFile: string): Promise<void> {
  const config = loadConfig(configFile);
  const report: Record<string, unknown> = {
    enabled: config.grok_bot.enabled,
    reply_listener: config.grok_bot.reply.enabled,
    webhook_url_set: Boolean(process.env[config.grok_bot.webhook_url_env]),
    webhook_key_set: Boolean(process.env[config.grok_bot.webhook_key_env]),
    reply_token_set: Boolean(process.env[config.grok_bot.reply.token_env]),
  };

  if (!config.grok_bot.enabled || !config.grok_bot.reply.enabled) {
    report.ok = false;
    report.error =
      "Enable grok_bot.enabled and grok_bot.reply.enabled, and set the webhook URL, webhook key, and reply token.";
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = 1;
    return;
  }

  if (isLoopbackBind(config.grok_bot.reply.bind)) {
    report.warning =
      "The reply listener is bound to loopback. Grok Bot in the cloud cannot reach localhost or a private LAN address. Expose this listener through a public HTTPS URL or tunnel, and add that hostname to grok_bot.reply.allowed_hosts.";
  }

  const runtime = await createRuntime(config);
  try {
    const status = runtime.engine.grokBotStatus();
    report.status = status;
    report.reply_port = runtime.grokBotReplyPort;
    if (!status.ready) {
      report.ok = false;
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      process.exitCode = 1;
      return;
    }

    const started = Date.now();
    const answer = await runtime.engine.ask({
      conversation_id: "grok-bot-smoke",
      text: "ask Grok Bot Reply with the single word pong.",
    });
    report.round_trip = {
      latency_ms: Date.now() - started,
      pending: answer.metadata.grok_bot_pending,
      route: answer.metadata.route,
      runs: answer.metadata.grok_bot_runs,
      text: answer.text.slice(0, 300),
    };

    if (answer.metadata.grok_bot_pending) {
      const deadline = Date.now() + config.grok_bot.request_ttl_ms;
      while (Date.now() < deadline) {
        const view = runtime.engine.conversationView("grok-bot-smoke");
        const late = [...view.messages].reverse().find((message) => message.source === "grok_bot");
        if (late) {
          report.round_trip = {
            ...(report.round_trip as Record<string, unknown>),
            late_reply: late.content.slice(0, 300),
            pending: false,
          };
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }

    const trip = report.round_trip as { pending?: boolean; text?: string; late_reply?: string };
    const gotReply = Boolean(trip.late_reply) || (trip.pending === false && !/still working/i.test(trip.text ?? ""));
    report.ok = gotReply;
    if (!gotReply) {
      report.error =
        "The webhook may have been accepted, but no reply arrived through the MCP listener. Check the routine prompt, the public MCP URL, and the reply token.";
      process.exitCode = 1;
    }
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await runtime.close();
  }
}
