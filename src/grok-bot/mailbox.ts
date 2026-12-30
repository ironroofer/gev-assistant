import { randomUUID } from "node:crypto";

export interface PendingTurn {
  id: string;
  conversationId: string;
  createdAt: number;
  expiresAt: number;
  progress: string | null;
  progressUsed: boolean;
  reply: string | null;
  cancelled: boolean;
  timedOut: boolean;
  delivered: boolean;
  toolCalls: number;
}

export type DeliverResult =
  | { ok: true }
  | { ok: false; reason: string };

export class GrokBotMailbox {
  private readonly turns = new Map<string, PendingTurn>();
  private readonly waiters = new Map<string, Array<(turn: PendingTurn) => void>>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxReplyChars: number,
    private readonly maxProgressChars: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  create(conversationId: string): PendingTurn {
    const id = randomUUID();
    const createdAt = this.now();
    const turn: PendingTurn = {
      id,
      conversationId,
      createdAt,
      expiresAt: createdAt + this.ttlMs,
      progress: null,
      progressUsed: false,
      reply: null,
      cancelled: false,
      timedOut: false,
      delivered: false,
      toolCalls: 0,
    };
    this.turns.set(id, turn);
    return turn;
  }

  get(id: string): PendingTurn | undefined {
    return this.turns.get(id);
  }

  cancel(id: string): void {
    const turn = this.turns.get(id);
    if (!turn || turn.reply) return;
    turn.cancelled = true;
    this.notify(turn);
  }

  markTimedOut(id: string): void {
    const turn = this.turns.get(id);
    if (!turn || turn.reply) return;
    turn.timedOut = true;
  }

  markDelivered(id: string): void {
    const turn = this.turns.get(id);
    if (turn) turn.delivered = true;
  }

  pending(id: string): { ok: true; turn: PendingTurn } | { ok: false; reason: string } {
    const turn = this.turns.get(id);
    if (!turn || turn.cancelled) return { ok: false, reason: "request_id is unknown" };
    if (this.now() > turn.expiresAt) return { ok: false, reason: "request_id is expired" };
    if (turn.reply) return { ok: false, reason: "request_id was already answered" };
    return { ok: true, turn };
  }

  noteToolCall(id: string, maxPerRequest: number): { ok: true } | { ok: false; reason: string } {
    const pending = this.pending(id);
    if (!pending.ok) return pending;
    if (pending.turn.toolCalls >= maxPerRequest) {
      return { ok: false, reason: "tool call limit reached for this request_id" };
    }
    pending.turn.toolCalls += 1;
    return { ok: true };
  }

  reportProgress(id: string, text: string): DeliverResult {
    const turn = this.lookup(id);
    if (!turn.ok) return turn;
    if (turn.turn.reply) return { ok: false, reason: "request_id was already answered" };
    if (turn.turn.progressUsed) return { ok: false, reason: "progress was already reported for this request_id" };
    if (text.length > this.maxProgressChars) return { ok: false, reason: "progress text is too large" };
    turn.turn.progressUsed = true;
    turn.turn.progress = text;
    this.notify(turn.turn);
    return { ok: true };
  }

  deliver(id: string, text: string): DeliverResult {
    const turn = this.lookup(id);
    if (!turn.ok) return turn;
    if (turn.turn.reply) return { ok: false, reason: "request_id was already answered" };
    if (text.length > this.maxReplyChars) return { ok: false, reason: "reply text is too large" };
    if (!text.trim()) return { ok: false, reason: "reply text is empty" };
    turn.turn.reply = text;
    this.notify(turn.turn);
    return { ok: true };
  }

  wait(id: string, waitMs: number): Promise<PendingTurn> {
    const turn = this.turns.get(id);
    if (!turn) return Promise.reject(new Error("unknown request"));
    if (turn.reply || turn.cancelled) return Promise.resolve(turn);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const list = this.waiters.get(id) ?? [];
        this.waiters.set(
          id,
          list.filter((item) => item !== onDone),
        );
        resolve(this.turns.get(id) ?? turn);
      }, waitMs);
      const onDone = (updated: PendingTurn) => {
        if (!updated.reply && !updated.cancelled) return;
        clearTimeout(timer);
        resolve(updated);
      };
      const list = this.waiters.get(id) ?? [];
      list.push(onDone);
      this.waiters.set(id, list);
    });
  }

  private lookup(id: string): { ok: true; turn: PendingTurn } | { ok: false; reason: string } {
    const turn = this.turns.get(id);
    if (!turn) return { ok: false, reason: "request_id is unknown" };
    if (turn.cancelled) return { ok: false, reason: "request_id is unknown" };
    if (this.now() > turn.expiresAt) return { ok: false, reason: "request_id is expired" };
    return { ok: true, turn };
  }

  private notify(turn: PendingTurn): void {
    const list = this.waiters.get(turn.id) ?? [];
    for (const waiter of list) waiter(turn);
  }
}
