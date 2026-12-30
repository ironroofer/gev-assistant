import { fetchWithTimeout } from "../http-util.ts";
import type { GrokBotWebhookPayload } from "./payload.ts";

export class GrokBotAdapter {
  constructor(
    private readonly options: {
      enabled: boolean;
      webhookUrl: string | undefined;
      webhookKey: string | undefined;
      timeoutMs: number;
    },
  ) {}

  status(): { enabled: boolean; ready: boolean; reason: string } {
    if (!this.options.enabled) return { enabled: false, ready: false, reason: "disabled in config" };
    if (!this.options.webhookUrl) {
      return { enabled: true, ready: false, reason: "missing GROK_BOT_WEBHOOK_URL" };
    }
    if (!this.options.webhookKey) {
      return { enabled: true, ready: false, reason: "missing GROK_BOT_WEBHOOK_KEY" };
    }
    return { enabled: true, ready: true, reason: "ready" };
  }

  async post(payload: GrokBotWebhookPayload): Promise<void> {
    const status = this.status();
    if (!status.ready) throw new Error(status.reason);
    const response = await fetchWithTimeout(
      this.options.webhookUrl!,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.options.webhookKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      },
      this.options.timeoutMs,
    );
    if (response.status !== 200) {
      throw new Error(`Grok Bot webhook did not accept the run (${response.status})`);
    }
  }
}
