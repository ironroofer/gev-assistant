import type { AppConfig, ForcedRoute, RouteDecision, RouteName } from "./types.ts";

const TIME_RE =
  /^(what('?s| is) the time|what time is it|current time|time now|date today|what('?s| is) the date|today'?s date)\??$/i;
const STATUS_RE =
  /^(status|service status|health|are you (up|ok|online)|system status)\??$/i;
const HELP_RE = /^(help|what can you do|commands)\??$/i;
const SECOND_OPINION_RE =
  /\b(second opinion|ask chatgpt|ask claude|double[- ]check (this|that|with)|what would (chatgpt|claude) say)\b/i;
const COMPLEX_RE =
  /\b(analy[sz]e|compare|evaluate|design|architecture|prove|derive|debug|trade-?offs?|in depth|step[- ]by[- ]step|write a (detailed|thorough)|implement|refactor)\b/i;

export function classifyDeterministic(text: string): string | null {
  const trimmed = text.trim();
  if (TIME_RE.test(trimmed)) return "time";
  if (STATUS_RE.test(trimmed)) return "status";
  if (HELP_RE.test(trimmed)) return "help";
  return null;
}

export function decideRoute(
  text: string,
  forced: ForcedRoute | undefined,
  config: AppConfig,
): RouteDecision {
  if (forced && forced !== "auto") {
    return {
      route: forced,
      reason: `forced route ${forced}`,
      thinking: forced === "complex" || forced === "second_opinion",
      forced: true,
    };
  }

  const deterministic = classifyDeterministic(text);
  if (deterministic) {
    return {
      route: "deterministic",
      reason: `matched deterministic command: ${deterministic}`,
      thinking: false,
      forced: false,
    };
  }

  if (SECOND_OPINION_RE.test(text)) {
    return {
      route: "second_opinion",
      reason: "request asked for a second opinion",
      thinking: true,
      forced: false,
    };
  }

  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const complex =
    text.length >= config.routing.complex_min_chars ||
    words >= config.routing.complex_min_words ||
    COMPLEX_RE.test(text) ||
    text.includes("```");
  if (complex) {
    const why: string[] = [];
    if (text.length >= config.routing.complex_min_chars) why.push("length");
    if (words >= config.routing.complex_min_words) why.push("word count");
    if (COMPLEX_RE.test(text)) why.push("analysis keywords");
    if (text.includes("```")) why.push("code fence");
    return {
      route: "complex",
      reason: `classified as complex (${why.join(", ")})`,
      thinking: true,
      forced: false,
    };
  }

  return {
    route: "local",
    reason: "everyday request; local model with tools",
    thinking: false,
    forced: false,
  };
}

export function targetForRoute(route: RouteName, config: AppConfig): string {
  if (route === "deterministic") return "deterministic";
  if (route === "local") return "local";
  if (route === "complex") return config.routing.complex_target;
  return config.routing.second_opinion_target;
}
