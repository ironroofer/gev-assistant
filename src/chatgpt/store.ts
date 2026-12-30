import { mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export interface ChatGPTCredentials {
  email?: string;
  issuer: string;
  subject: string;
  client_id: string;
  ext_agent_host_id: string;
  id_token: string;
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  expires_at: number;
  scopes: string[];
  saved_at: string;
}

export class CredentialStore {
  readonly dir: string;
  readonly credPath: string;
  readonly hostPath: string;
  readonly clientPath: string;

  constructor(dataDir: string) {
    this.dir = dataDir;
    this.credPath = join(dataDir, "chatgpt-credentials.json");
    this.hostPath = join(dataDir, "host-id");
    this.clientPath = join(dataDir, "chatgpt-client.json");
  }

  ensureDir(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
  }

  hostId(): string {
    this.ensureDir();
    if (existsSync(this.hostPath)) {
      return readFileSync(this.hostPath, "utf8").trim();
    }
    const value = `urn:uuid:${randomUUID()}`;
    writeFileSync(this.hostPath, `${value}\n`, { mode: 0o600 });
    chmodSync(this.hostPath, 0o600);
    return value;
  }

  load(): ChatGPTCredentials | null {
    try {
      const parsed = JSON.parse(readFileSync(this.credPath, "utf8")) as ChatGPTCredentials;
      if (!parsed.access_token || !parsed.client_id || !parsed.subject) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  save(creds: ChatGPTCredentials): void {
    this.ensureDir();
    const tmp = `${this.credPath}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(creds, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.credPath);
    chmodSync(this.credPath, 0o600);
  }

  saveClient(record: { client_id: string; subject: string; email?: string }): void {
    this.ensureDir();
    writeFileSync(this.clientPath, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    chmodSync(this.clientPath, 0o600);
  }

  loadClient(): { client_id: string; subject: string; email?: string } | null {
    try {
      return JSON.parse(readFileSync(this.clientPath, "utf8")) as {
        client_id: string;
        subject: string;
        email?: string;
      };
    } catch {
      return null;
    }
  }

  clearTokens(): void {
    const current = this.load();
    if (!current) return;
    this.saveClient({
      client_id: current.client_id,
      subject: current.subject,
      email: current.email,
    });
    try {
      writeFileSync(this.credPath, "", { mode: 0o600 });
    } catch {
      // ignore
    }
    try {
      renameSync(this.credPath, `${this.credPath}.cleared`);
    } catch {
      // ignore
    }
  }
}
