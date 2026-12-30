import type { AdapterStatus } from "./types.ts";

export interface DeterministicContext {
  now: Date;
  adapters: AdapterStatus[];
  gevAvailable: boolean;
  bind: string;
  port: number;
}

export function runDeterministic(kind: string, ctx: DeterministicContext): string {
  if (kind === "time") {
    return `It is ${ctx.now.toISOString()} UTC.`;
  }
  if (kind === "status") {
    const models = ctx.adapters
      .map((adapter) => `${adapter.id}: ${adapter.ready ? "ready" : adapter.reason}`)
      .join("; ");
    return `Assistant is up on ${ctx.bind}:${ctx.port}. GEV data: ${
      ctx.gevAvailable ? "available" : "unavailable"
    }. ${models}.`;
  }
  if (kind === "help") {
    return "Ask a question, or use commands such as time, status, and help. You can force a route with local, complex, or second_opinion. Say connect me to Grok Bot to hand the conversation over, ask Grok Bot followed by a question for one turn, or say back to local when you are done.";
  }
  return "Unknown command.";
}
