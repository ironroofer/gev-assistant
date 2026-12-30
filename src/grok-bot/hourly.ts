import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface HourlyCount {
  hour: string;
  used: number;
  limit: number;
}

function hourKey(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(
    now.getUTCDate(),
  ).padStart(2, "0")}T${String(now.getUTCHours()).padStart(2, "0")}`;
}

export class GrokBotHourlyCap {
  private readonly path: string;

  constructor(
    dataDir: string,
    private readonly limit: number,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.path = join(dataDir, "grok-bot-hourly.json");
  }

  snapshot(): HourlyCount {
    const hour = hourKey(this.now());
    const stored = this.read();
    const used = stored.hour === hour ? stored.used : 0;
    return { hour, used, limit: this.limit };
  }

  assertAvailable(): HourlyCount {
    const current = this.snapshot();
    if (current.used >= current.limit) {
      throw new Error(
        `Grok Bot hourly cap reached: ${current.used} of ${current.limit} runs this hour`,
      );
    }
    return current;
  }

  recordAccepted(): HourlyCount {
    const current = this.snapshot();
    const next = { hour: current.hour, used: current.used + 1 };
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(next)}\n`, { mode: 0o600 });
    renameSync(tmp, this.path);
    return { ...next, limit: this.limit };
  }

  private read(): { hour: string; used: number } {
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as { hour?: string; used?: number };
      if (typeof parsed.hour === "string" && typeof parsed.used === "number") {
        return { hour: parsed.hour, used: parsed.used };
      }
    } catch {
      // Missing or unreadable files start a fresh hour rather than inventing usage.
    }
    return { hour: "", used: 0 };
  }
}
