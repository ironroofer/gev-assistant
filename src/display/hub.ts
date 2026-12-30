import { randomUUID } from "node:crypto";
import { embedUrl, validateView, viewShareUrl, type DisplayView } from "./view.ts";

export interface EvidenceItem {
  n: number;
  kind: "reported" | "observed" | "inference";
  title: string;
  source: string;
  time: string;
  url?: string;
  lat?: number;
  lon?: number;
  detail?: string;
  aircraft_id?: string;
}

export interface AppliedStep {
  step: string;
  ok: boolean;
  error?: string;
}

export interface AppliedReport {
  id: string;
  ok: boolean;
  steps: AppliedStep[];
  error?: string;
}

interface PendingDisplay {
  id: string;
  view: DisplayView;
  postedAt: number;
  remember: boolean;
}

interface ConversationDisplay {
  lastView: DisplayView | null;
  history: DisplayView[];
  evidence: EvidenceItem[];
  pending: PendingDisplay | null;
  lastApplied: AppliedReport | null;
  consoleSeenAt: number;
  nextEvidence: number;
}

export interface DisplaySnapshot {
  embed_url: string;
  gev_origin: string;
  console_open: boolean;
  pending: { id: string; view: DisplayView } | null;
  last_view: DisplayView | null;
  last_applied: AppliedReport | null;
  full_gev_url: string | null;
  evidence: EvidenceItem[];
  history_depth: number;
  user_map_state: string;
}

const USER_MAP_STATE =
  "Embed mode does not report the user's own map drags or clicks. Follow-ups use the last view this console posted and the numbered evidence list.";

export class DisplayHub {
  private readonly items = new Map<string, ConversationDisplay>();
  private readonly waiters = new Map<string, Array<(report: AppliedReport) => void>>();

  constructor(
    private readonly apiBase: string,
    private readonly now: () => number = () => Date.now(),
    private readonly consoleFreshMs = 10_000,
    private readonly applyTimeoutMs = 45_000,
  ) {}

  private state(conversationId: string): ConversationDisplay {
    const existing = this.items.get(conversationId);
    if (existing) return existing;
    const created: ConversationDisplay = {
      lastView: null,
      history: [],
      evidence: [],
      pending: null,
      lastApplied: null,
      consoleSeenAt: 0,
      nextEvidence: 1,
    };
    this.items.set(conversationId, created);
    return created;
  }

  noteConsole(conversationId: string): void {
    this.state(conversationId).consoleSeenAt = this.now();
  }

  consoleOpen(conversationId: string): boolean {
    const seen = this.state(conversationId).consoleSeenAt;
    return seen > 0 && this.now() - seen <= this.consoleFreshMs;
  }

  snapshot(conversationId: string): DisplaySnapshot {
    const state = this.state(conversationId);
    const origin = new URL(this.apiBase).origin;
    return {
      embed_url: embedUrl(this.apiBase),
      gev_origin: origin,
      console_open: this.consoleOpen(conversationId),
      pending: state.pending ? { id: state.pending.id, view: state.pending.view } : null,
      last_view: state.lastView,
      last_applied: state.lastApplied,
      full_gev_url: state.lastView ? viewShareUrl(this.apiBase, state.lastView) : null,
      evidence: state.evidence,
      history_depth: state.history.length,
      user_map_state: USER_MAP_STATE,
    };
  }

  contextText(conversationId: string): string {
    const snap = this.snapshot(conversationId);
    const lines = [
      "Console display state. This is the last view posted by the console, not the user's own map drags.",
      snap.user_map_state,
    ];
    if (snap.last_view) {
      lines.push(`Last posted view: ${JSON.stringify(snap.last_view)}`);
    } else {
      lines.push("No view has been posted yet.");
    }
    if (snap.evidence.length) {
      lines.push("Numbered evidence:");
      for (const item of snap.evidence) {
        lines.push(
          `${item.n}. [${item.kind}] ${item.title} | source: ${item.source} | time: ${item.time}${
            item.lat !== undefined && item.lon !== undefined ? ` | ${item.lat},${item.lon}` : ""
          }`,
        );
      }
    } else {
      lines.push("No numbered evidence yet.");
    }
    return lines.join("\n");
  }

  addEvidence(conversationId: string, items: Array<Omit<EvidenceItem, "n">>): EvidenceItem[] {
    const state = this.state(conversationId);
    const added: EvidenceItem[] = [];
    for (const item of items) {
      const row = { ...item, n: state.nextEvidence };
      state.nextEvidence += 1;
      state.evidence.push(row);
      added.push(row);
    }
    if (state.evidence.length > 40) state.evidence.splice(0, state.evidence.length - 40);
    return added;
  }

  reportApplied(conversationId: string, report: AppliedReport): { ok: true } | { ok: false; error: string } {
    const state = this.state(conversationId);
    this.noteConsole(conversationId);
    if (!state.pending || state.pending.id !== report.id) {
      return { ok: false, error: "no matching display command" };
    }
    state.lastApplied = report;
    if (report.ok) {
      if (state.pending.remember && state.lastView) state.history.push(state.lastView);
      if (state.history.length > 12) state.history.shift();
      state.lastView = state.pending.view;
    }
    state.pending = null;
    const waiting = this.waiters.get(report.id) ?? [];
    this.waiters.delete(report.id);
    for (const resolve of waiting) resolve(report);
    return { ok: true };
  }

  takePreviousView(conversationId: string): DisplayView | null {
    return this.state(conversationId).history.pop() ?? null;
  }

  restorePreviousView(conversationId: string, view: DisplayView): void {
    this.state(conversationId).history.push(view);
  }

  lastView(conversationId: string): DisplayView | null {
    return this.state(conversationId).lastView;
  }

  evidenceItem(conversationId: string, n: number | null): EvidenceItem | null {
    const items = this.state(conversationId).evidence;
    if (n !== null) return items.find((item) => item.n === n) ?? null;
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (item.lat !== undefined && item.lon !== undefined) return item;
    }
    return items.at(-1) ?? null;
  }

  async show(
    conversationId: string,
    rawView: unknown,
    options: { remember?: boolean } = {},
  ): Promise<{ ok: boolean; text: string }> {
    const checked = validateView(rawView);
    if (!checked.ok) return { ok: false, text: `Display rejected: ${checked.error} Nothing was shown.` };
    if (!this.consoleOpen(conversationId)) {
      return {
        ok: false,
        text: "Display not shown: the console page is not open, so the globe did not change.",
      };
    }
    const state = this.state(conversationId);
    if (state.pending) {
      const stale = state.pending.id;
      state.pending = null;
      const waiting = this.waiters.get(stale) ?? [];
      this.waiters.delete(stale);
      const report = { id: stale, ok: false, steps: [], error: "superseded by a newer display command" };
      for (const resolve of waiting) resolve(report);
    }
    const id = randomUUID();
    state.pending = { id, view: checked.view, postedAt: this.now(), remember: options.remember !== false };
    const report = await new Promise<AppliedReport>((resolve) => {
      const timer = setTimeout(() => {
        const waiting = this.waiters.get(id) ?? [];
        this.waiters.delete(id);
        if (state.pending?.id === id) state.pending = null;
        resolve({
          id,
          ok: false,
          steps: [],
          error: "console did not report gev:view-applied before the display timeout",
        });
      }, this.applyTimeoutMs);
      const list = this.waiters.get(id) ?? [];
      list.push((value) => {
        clearTimeout(timer);
        resolve(value);
      });
      this.waiters.set(id, list);
    });
    const failed = report.steps.filter((step) => !step.ok);
    const appeared = report.steps.filter((step) => step.ok).map((step) => step.step);
    const lines = [
      report.ok
        ? "Display applied. Report only the steps that succeeded."
        : "Display did not fully apply. Do not claim a failed step appeared.",
      `ok: ${report.ok ? "true" : "false"}`,
      `appeared: ${appeared.length ? appeared.join(", ") : "none"}`,
      `failed: ${
        failed.length
          ? failed.map((step) => `${step.step}${step.error ? ` (${step.error})` : ""}`).join(", ")
          : "none"
      }`,
      report.error ? `error: ${report.error}` : "",
      `steps: ${JSON.stringify(report.steps)}`,
      `view: ${JSON.stringify(checked.view)}`,
    ].filter(Boolean);
    return { ok: report.ok, text: lines.join("\n") };
  }
}
