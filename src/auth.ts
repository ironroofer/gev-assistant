import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { isLoopbackBind } from "./config.ts";

export interface AuthConfig {
  bind: string;
  allowed_hosts: string[];
  accessToken: string | undefined;
}

export interface AuthResult {
  ok: boolean;
  status: number;
  error?: string;
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function hostName(header: string | undefined): string | null {
  if (!header) return null;
  const trimmed = header.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end === -1 ? trimmed : trimmed.slice(1, end);
  }
  return trimmed.split(":")[0] ?? null;
}

export function originHost(origin: string | undefined): string | null {
  if (!origin) return null;
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function tokenRequired(bind: string): boolean {
  return !isLoopbackBind(bind);
}

export function authorize(req: IncomingMessage, config: AuthConfig): AuthResult {
  const host = hostName(req.headers.host);
  const allowed = new Set(config.allowed_hosts.map((item) => item.toLowerCase()));
  if (!host || !allowed.has(host)) {
    return { ok: false, status: 400, error: "invalid host" };
  }

  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  if (origin) {
    const originHostname = originHost(origin);
    if (!originHostname || !allowed.has(originHostname)) {
      return { ok: false, status: 403, error: "invalid origin" };
    }
  }

  if (tokenRequired(config.bind)) {
    if (!config.accessToken) {
      return { ok: false, status: 500, error: "access token required for non-loopback bind" };
    }
    const header = req.headers.authorization;
    const bearer =
      typeof header === "string" && header.toLowerCase().startsWith("bearer ")
        ? header.slice(7).trim()
        : "";
    const alt = typeof req.headers["x-access-token"] === "string" ? req.headers["x-access-token"] : "";
    const provided = bearer || alt;
    if (!provided || !safeEqual(provided, config.accessToken)) {
      return { ok: false, status: 401, error: "unauthorized" };
    }
  }

  return { ok: true, status: 200 };
}

export function assertBindAllowed(bind: string, accessToken: string | undefined): void {
  if (tokenRequired(bind) && !accessToken) {
    throw new Error(
      "Binding to a non-loopback address requires GEV_ASSISTANT_ACCESS_TOKEN in the environment",
    );
  }
}
