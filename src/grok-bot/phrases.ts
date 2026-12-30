export type GrokBotPhrase =
  | { kind: "connect" }
  | { kind: "disconnect" }
  | { kind: "one_off"; text: string }
  | { kind: "none" };

const CONNECT_RE =
  /^(?:please\s+)?(?:connect(?:\s+me)?(?:\s+to)?|hand(?:\s+me|\s+this)?(?:\s+over)?(?:\s+to)?|talk(?:\s+to)?|switch(?:\s+to)?)\s+(?:the\s+)?grok\s+bot(?:\s+please|\s+now)?[.!?]?$/i;

const DISCONNECT_RE =
  /^(?:please\s+)?(?:disconnect(?:\s+from\s+(?:the\s+)?grok\s+bot)?|back\s+to\s+(?:the\s+)?local(?:\s+model)?|leave\s+(?:the\s+)?grok\s+bot|stop\s+(?:talking\s+to\s+)?(?:the\s+)?grok\s+bot)(?:\s+please)?[.!?]?$/i;

const ONE_OFF_RE = /^(?:please\s+)?ask\s+(?:the\s+)?grok\s+bot[:,]?\s+(\S[\s\S]*)$/i;

export function classifyGrokBotPhrase(text: string): GrokBotPhrase {
  const trimmed = text.trim();
  if (!trimmed) return { kind: "none" };
  if (CONNECT_RE.test(trimmed)) return { kind: "connect" };
  if (DISCONNECT_RE.test(trimmed)) return { kind: "disconnect" };
  const oneOff = trimmed.match(ONE_OFF_RE);
  if (oneOff?.[1]?.trim()) return { kind: "one_off", text: oneOff[1].trim() };
  return { kind: "none" };
}
