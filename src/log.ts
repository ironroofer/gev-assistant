const SECRET_KEYS = [
  "authorization",
  "access_token",
  "refresh_token",
  "id_token",
  "api_key",
  "token",
  "code",
  "code_verifier",
  "client_secret",
];

export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      if (SECRET_KEYS.includes(key.toLowerCase())) out[key] = "[redacted]";
      else out[key] = redact(nested);
    }
    return out;
  }
  if (typeof value === "string") {
    return value
      .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [redacted]")
      .replace(/(access_token|refresh_token|id_token)=([^&\s]+)/gi, "$1=[redacted]");
  }
  return value;
}

export function createLogger(options: { logContents: boolean }): Logger {
  const write = (level: string, message: string, fields?: Record<string, unknown>) => {
    const payload: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level,
      msg: message,
    };
    if (fields) {
      const safe = redact(fields) as Record<string, unknown>;
      if (!options.logContents) {
        delete safe.text;
        delete safe.content;
        delete safe.messages;
        delete safe.prompt;
      }
      Object.assign(payload, safe);
    }
    process.stderr.write(`${JSON.stringify(payload)}\n`);
  };
  return {
    info: (message, fields) => write("info", message, fields),
    warn: (message, fields) => write("warn", message, fields),
    error: (message, fields) => write("error", message, fields),
  };
}
