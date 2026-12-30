import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface SpendRecord {
  month: string;
  adapters: Record<string, { usd: number; requests: number }>;
}

function monthKey(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

export class SpendTracker {
  private readonly path: string;

  constructor(dataDir: string) {
    this.path = join(dataDir, "spend.json");
  }

  private read(): SpendRecord {
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as SpendRecord;
      if (!parsed || typeof parsed !== "object" || typeof parsed.month !== "string") {
        throw new Error("invalid spend file");
      }
      return parsed;
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === "ENOENT") {
        return { month: monthKey(), adapters: {} };
      }
      throw new Error("spend ledger unreadable; refusing paid cloud calls");
    }
  }

  private write(record: SpendRecord): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  snapshot(adapterId: string): { usd: number; requests: number; month: string } {
    const record = this.current();
    const entry = record.adapters[adapterId] ?? { usd: 0, requests: 0 };
    return { ...entry, month: record.month };
  }

  current(): SpendRecord {
    const record = this.read();
    const month = monthKey();
    if (record.month !== month) return { month, adapters: {} };
    return record;
  }

  assertCanSpend(adapterId: string, capUsd: number, estimatedUsd: number): void {
    if (!(capUsd > 0)) {
      throw new Error(`monthly spend cap for ${adapterId} is missing or zero; failing closed`);
    }
    const current = this.snapshot(adapterId);
    if (current.usd + estimatedUsd > capUsd) {
      throw new Error(
        `monthly spend cap reached for ${adapterId}: ${current.usd.toFixed(4)} + ${estimatedUsd.toFixed(4)} > ${capUsd}`,
      );
    }
  }

  addApiSpend(adapterId: string, usd: number): void {
    const record = this.current();
    const entry = record.adapters[adapterId] ?? { usd: 0, requests: 0 };
    entry.usd += usd;
    entry.requests += 1;
    record.adapters[adapterId] = entry;
    this.write(record);
  }

  addPlanRequest(adapterId: string): void {
    const record = this.current();
    const entry = record.adapters[adapterId] ?? { usd: 0, requests: 0 };
    entry.requests += 1;
    record.adapters[adapterId] = entry;
    this.write(record);
  }
}

export function estimateUsd(
  inputTokens: number,
  outputTokens: number,
  inputPerMillion: number,
  outputPerMillion: number,
): number {
  return (inputTokens / 1_000_000) * inputPerMillion + (outputTokens / 1_000_000) * outputPerMillion;
}
