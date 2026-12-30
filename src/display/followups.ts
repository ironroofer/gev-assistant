export type FollowUp =
  | { kind: "back" }
  | { kind: "military" }
  | { kind: "zoom"; n: number | null };

export function classifyFollowUp(text: string): FollowUp | null {
  const trimmed = text.trim().replace(/^(jarvis|hey jarvis)[,:]?\s+/i, "");
  if (/^(go back|back|previous view|undo that)\.?$/i.test(trimmed)) return { kind: "back" };
  if (/^(only military|military only|just military|show only military)\.?$/i.test(trimmed)) {
    return { kind: "military" };
  }
  const numbered = trimmed.match(/^(?:zoom in on|show|focus)\s+(?:item\s+|number\s+|#)?(\d+)\.?$/i);
  if (numbered) return { kind: "zoom", n: Number(numbered[1]) };
  if (/^(zoom in on that one|zoom in|that one|show that one)\.?$/i.test(trimmed)) {
    return { kind: "zoom", n: null };
  }
  return null;
}

export function stripWakeWord(text: string): string {
  return text.trim().replace(/^(jarvis|hey jarvis)[,:]?\s+/i, "");
}
