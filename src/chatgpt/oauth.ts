import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { fetchWithTimeout, readJson } from "../http-util.ts";
import type { ChatGPTPlanConfig } from "../types.ts";
import { verifyIdToken, type Jwk } from "./jwt.ts";
import { CredentialStore, type ChatGPTCredentials } from "./store.ts";

const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const RESOURCE = "https://api.openai.com/v1";

export interface OAuthEndpoints {
  authorization: string;
  token: string;
  revocation: string;
  jwks: string;
  issuer: string;
}

function b64url(buffer: Buffer): string {
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export async function discoverEndpoints(config: ChatGPTPlanConfig): Promise<OAuthEndpoints> {
  if (
    config.authorization_endpoint &&
    config.token_endpoint &&
    config.revocation_endpoint &&
    config.jwks_uri
  ) {
    return {
      authorization: config.authorization_endpoint,
      token: config.token_endpoint,
      revocation: config.revocation_endpoint,
      jwks: config.jwks_uri,
      issuer: config.auth_issuer,
    };
  }
  const url = `${config.auth_issuer.replace(/\/$/, "")}/.well-known/openid-configuration`;
  const response = await fetchWithTimeout(url, {}, 10000);
  if (!response.ok) throw new Error("could not load OpenID configuration");
  const json = (await readJson(response)) as Record<string, string>;
  return {
    authorization: json.authorization_endpoint,
    token: json.token_endpoint,
    revocation: json.revocation_endpoint,
    jwks: json.jwks_uri,
    issuer: json.issuer || config.auth_issuer,
  };
}

async function loadJwks(uri: string): Promise<{ keys: Jwk[] }> {
  const response = await fetchWithTimeout(uri, {}, 10000);
  if (!response.ok) throw new Error("could not load JWKS");
  return (await readJson(response)) as { keys: Jwk[] };
}

function parseScopes(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string") return value.split(/\s+/).filter(Boolean);
  return [];
}

export class ChatGPTOAuth {
  private refreshLock: Promise<void> = Promise.resolve();

  constructor(
    private readonly config: ChatGPTPlanConfig,
    private readonly store: CredentialStore,
  ) {}

  status(): {
    signed_in: boolean;
    plan_usage: boolean;
    email?: string;
    client_id?: string;
    host_id: string;
    expires_at?: number;
  } {
    const host_id = this.store.hostId();
    const creds = this.store.load();
    if (!creds) return { signed_in: false, plan_usage: false, host_id };
    return {
      signed_in: true,
      plan_usage: creds.scopes.includes("chatgpt.tokens.use.direct"),
      email: creds.email,
      client_id: creds.client_id,
      host_id,
      expires_at: creds.expires_at,
    };
  }

  async signIn(options: {
    openBrowser?: boolean;
    timeoutMs?: number;
    onAuthorizeUrl?: (url: string) => void;
  } = {}): Promise<ChatGPTCredentials> {
    const endpoints = await discoverEndpoints(this.config);
    const hostId = this.store.hostId();
    const saved = this.store.load() ?? this.store.loadClient();
    const { verifier, challenge } = pkcePair();
    const state = b64url(randomBytes(16));
    const nonce = b64url(randomBytes(16));
    const timeoutMs = options.timeoutMs ?? 5 * 60 * 1000;

    const callback = await new Promise<{
      code?: string;
      state?: string;
      client_id?: string;
      error?: string;
      redirectUri: string;
    }>((resolve, reject) => {
      const server = createServer((req, res) => {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        if (url.pathname !== this.config.redirect_path) {
          res.writeHead(404);
          res.end("not found");
          return;
        }
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        res.end("Sign-in complete. You can close this tab.");
        resolve({
          code: url.searchParams.get("code") ?? undefined,
          state: url.searchParams.get("state") ?? undefined,
          client_id: url.searchParams.get("client_id") ?? undefined,
          error: url.searchParams.get("error") ?? undefined,
          redirectUri: `http://127.0.0.1:${(server.address() as { port: number }).port}${this.config.redirect_path}`,
        });
        server.close();
      });
      server.listen(0, "127.0.0.1", () => {
        const port = (server.address() as { port: number }).port;
        const redirectUri = `http://127.0.0.1:${port}${this.config.redirect_path}`;
        const params = new URLSearchParams({
          response_type: "code",
          redirect_uri: redirectUri,
          scope: SCOPES,
          resource: RESOURCE,
          state,
          nonce,
          code_challenge_method: "S256",
          code_challenge: challenge,
          ext_agent_host_id: hostId,
        });
        if (saved?.client_id) {
          params.set("client_id", saved.client_id);
          const creds = this.store.load();
          if (creds?.id_token) params.set("id_token_hint", creds.id_token);
          if (creds?.email) params.set("login_hint", creds.email);
        } else {
          params.set("client_id", "dynamic_agent_client");
          params.set("agent_name_hint", this.config.agent_name);
        }
        const authorizeUrl = `${endpoints.authorization}?${params.toString()}`;
        const printable = authorizeUrl.replace(/id_token_hint=[^&]+/g, "id_token_hint=[redacted]");
        process.stderr.write(`Open this URL to sign in with ChatGPT:\n${printable}\n`);
        options.onAuthorizeUrl?.(authorizeUrl);
        if (options.openBrowser !== false) {
          import("node:child_process").then(({ spawn }) => {
            const opener = process.platform === "darwin" ? "open" : "xdg-open";
            spawn(opener, [authorizeUrl], { stdio: "ignore", detached: true }).unref();
          });
        }
      });
      const timer = setTimeout(() => {
        server.close();
        reject(new Error("sign-in timed out"));
      }, timeoutMs);
      server.on("close", () => clearTimeout(timer));
    });

    if (callback.state !== state) throw new Error("OAuth state mismatch");
    if (callback.error) throw new Error(`OAuth error: ${callback.error}`);
    if (!callback.code) throw new Error("OAuth callback missing code");

    const issuedClientId = saved?.client_id
      ? saved.client_id
      : callback.client_id;
    if (!issuedClientId || issuedClientId === "dynamic_agent_client") {
      throw new Error("registration incomplete: callback did not include an issued client_id");
    }
    if (saved?.client_id && callback.client_id && callback.client_id !== saved.client_id) {
      throw new Error("callback client_id does not match the saved registration");
    }

    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: issuedClientId,
      code: callback.code,
      code_verifier: verifier,
      redirect_uri: callback.redirectUri,
      resource: RESOURCE,
    });
    const tokenResponse = await fetchWithTimeout(
      endpoints.token,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      },
      15000,
    );
    const tokenJson = (await readJson(tokenResponse)) as Record<string, unknown>;
    if (!tokenResponse.ok) {
      throw new Error(`token exchange failed: ${String(tokenJson.error ?? tokenResponse.status)}`);
    }
    return this.persistTokenResponse({
      tokenJson,
      endpoints,
      issuedClientId,
      nonce,
      previousSubject: saved && "subject" in saved ? saved.subject : undefined,
    });
  }

  async getAccessToken(): Promise<string> {
    const creds = this.store.load();
    if (!creds) throw new Error("ChatGPT is not signed in");
    const now = Math.floor(Date.now() / 1000);
    if (creds.expires_at - 60 > now) return creds.access_token;
    await this.refresh();
    const next = this.store.load();
    if (!next) throw new Error("ChatGPT refresh failed");
    return next.access_token;
  }

  async refresh(): Promise<void> {
    const run = this.refreshLock.then(() => this.refreshOnce());
    this.refreshLock = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
  }

  private async refreshOnce(): Promise<void> {
    const creds = this.store.load();
    if (!creds?.refresh_token) throw new Error("no refresh token");
    const endpoints = await discoverEndpoints(this.config);
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: creds.client_id,
      refresh_token: creds.refresh_token,
      resource: RESOURCE,
    });
    const response = await fetchWithTimeout(
      endpoints.token,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      },
      15000,
    );
    const json = (await readJson(response)) as Record<string, unknown>;
    if (!response.ok) {
      const code = String(json.error ?? "");
      if (
        [
          "invalid_grant",
          "invalid_refresh_token",
          "token_expired",
          "refresh_token_expired",
          "refresh_token_invalidated",
          "refresh_token_reused",
        ].includes(code)
      ) {
        this.store.clearTokens();
      }
      throw new Error(`refresh failed: ${code || response.status}`);
    }
    const scopes = parseScopes(json.scope).length ? parseScopes(json.scope) : creds.scopes;
    const expiresIn = typeof json.expires_in === "number" ? json.expires_in : 3600;
    this.store.save({
      ...creds,
      access_token: String(json.access_token),
      refresh_token: typeof json.refresh_token === "string" ? json.refresh_token : creds.refresh_token,
      id_token: typeof json.id_token === "string" ? json.id_token : creds.id_token,
      expires_in: expiresIn,
      expires_at: Math.floor(Date.now() / 1000) + expiresIn,
      scopes,
      saved_at: new Date().toISOString(),
    });
  }

  async signOut(): Promise<{ revoked: boolean; message: string }> {
    const creds = this.store.load();
    if (!creds) return { revoked: true, message: "already signed out" };
    let revoked = false;
    try {
      const endpoints = await discoverEndpoints(this.config);
      const body = new URLSearchParams({
        token: creds.refresh_token,
        token_type_hint: "refresh_token",
        client_id: creds.client_id,
      });
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const response = await fetchWithTimeout(
            endpoints.revocation,
            {
              method: "POST",
              headers: { "content-type": "application/x-www-form-urlencoded" },
              body,
            },
            10000,
          );
          if (response.ok) {
            revoked = true;
            break;
          }
          if (response.status < 500) break;
        } catch {
          // retry
        }
        await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
      }
    } finally {
      this.store.clearTokens();
    }
    return {
      revoked,
      message: revoked
        ? "signed out"
        : "signed out locally; remote revocation was not confirmed. Disconnect the app in ChatGPT Settings if needed.",
    };
  }

  private async persistTokenResponse(options: {
    tokenJson: Record<string, unknown>;
    endpoints: OAuthEndpoints;
    issuedClientId: string;
    nonce: string;
    previousSubject?: string;
  }): Promise<ChatGPTCredentials> {
    const idToken = String(options.tokenJson.id_token ?? "");
    const jwks = await loadJwks(options.endpoints.jwks);
    const claims = verifyIdToken({
      token: idToken,
      jwks,
      issuer: options.endpoints.issuer,
      audience: options.issuedClientId,
      nonce: options.nonce,
    });
    if (options.previousSubject && claims.sub !== options.previousSubject) {
      throw new Error("signed-in identity does not match the selected account");
    }
    const scopes = parseScopes(options.tokenJson.scope);
    const expiresIn = typeof options.tokenJson.expires_in === "number" ? options.tokenJson.expires_in : 3600;
    const creds: ChatGPTCredentials = {
      email: typeof claims.email === "string" ? claims.email : undefined,
      issuer: options.endpoints.issuer,
      subject: String(claims.sub),
      client_id: options.issuedClientId,
      ext_agent_host_id: this.store.hostId(),
      id_token: idToken,
      access_token: String(options.tokenJson.access_token ?? ""),
      refresh_token: String(options.tokenJson.refresh_token ?? ""),
      token_type: String(options.tokenJson.token_type ?? "Bearer"),
      expires_in: expiresIn,
      expires_at: Math.floor(Date.now() / 1000) + expiresIn,
      scopes,
      saved_at: new Date().toISOString(),
    };
    if (!creds.access_token) throw new Error("token response missing access_token");
    this.store.save(creds);
    this.store.saveClient({
      client_id: creds.client_id,
      subject: creds.subject,
      email: creds.email,
    });
    return creds;
  }
}

export function planUsageEnabled(creds: ChatGPTCredentials | null): boolean {
  return Boolean(creds?.scopes.includes("chatgpt.tokens.use.direct"));
}
