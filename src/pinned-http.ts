import { readFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { X509Certificate } from "node:crypto";
import { Readable } from "node:stream";

export interface PinnedOptions {
  tokenFile?: string;
  pinnedCertFile?: string;
}

function readSecret(path: string): string {
  const value = readFileSync(path, "utf8").trim();
  if (!value) throw new Error("relay token file is empty");
  return value;
}

/** HTTPS request that trusts only the pinned certificate and checks its fingerprint. */
export function pinnedFetch(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  pinnedCertFile: string,
  signal?: AbortSignal,
): Promise<Response> {
  const pem = readFileSync(pinnedCertFile, "utf8");
  const pin = new X509Certificate(pem).fingerprint256;
  const target = new URL(url);
  if (target.protocol !== "https:") {
    return Promise.reject(new Error("pinned certificate requires an https URL"));
  }
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const req = httpsRequest(
      {
        host: target.hostname,
        port: target.port ? Number(target.port) : 443,
        path: target.pathname + target.search,
        method: init.method ?? "GET",
        headers,
        ca: [pem],
        rejectUnauthorized: true,
        checkServerIdentity: (_host, cert) =>
          cert.fingerprint256 === pin ? undefined : new Error("pinned certificate mismatch"),
      },
      (res) => {
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) for (const v of value) responseHeaders.append(key, v);
          else if (value !== undefined) responseHeaders.set(key, String(value));
        }
        const status = res.statusCode ?? 502;
        const noBody = status === 204 || status === 304 || (init.method ?? "GET") === "HEAD";
        resolve(
          new Response(noBody ? null : (Readable.toWeb(res) as ReadableStream), {
            status,
            headers: responseHeaders,
          }),
        );
      },
    );
    const timer = setTimeout(() => req.destroy(new Error("request timed out")), timeoutMs);
    const onAbort = () => req.destroy(new Error("request aborted"));
    signal?.addEventListener("abort", onAbort);
    req.on("close", () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    });
    req.on("error", (error) => reject(error));
    if (typeof init.body === "string") req.write(init.body);
    req.end();
  });
}

export function relayToken(tokenFile: string | undefined): string | undefined {
  return tokenFile ? readSecret(tokenFile) : undefined;
}
