import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class McpClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private starting: Promise<void> | null = null;
  available = false;
  lastError: string | null = null;

  constructor(
    private readonly options: {
      checkout: string;
      apiBase: string;
      node: string;
      timeoutMs: number;
    },
  ) {}

  async ensure(): Promise<boolean> {
    if (this.available && this.child && !this.child.killed) return true;
    if (!this.options.checkout) {
      this.available = false;
      this.lastError = "GEV checkout path is not configured";
      return false;
    }
    if (!this.starting) this.starting = this.start().finally(() => {
      this.starting = null;
    });
    try {
      await this.starting;
      return this.available;
    } catch (error) {
      this.available = false;
      this.lastError = error instanceof Error ? error.message : "GEV MCP failed";
      return false;
    }
  }

  async listTools(): Promise<McpTool[]> {
    const ok = await this.ensure();
    if (!ok) return [];
    const result = (await this.request("tools/list", {})) as { tools?: McpTool[] };
    return result.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const ok = await this.ensure();
    if (!ok) {
      return { text: "God's Eye View data is unavailable.", isError: true };
    }
    try {
      const result = (await this.request("tools/call", { name, arguments: args })) as {
        isError?: boolean;
        content?: Array<{ type?: string; text?: string }>;
      };
      const text = (result.content ?? [])
        .filter((item) => item.type === "text" && item.text)
        .map((item) => item.text)
        .join("\n");
      return { text: text || "God's Eye View returned no text.", isError: Boolean(result.isError) };
    } catch (error) {
      this.available = false;
      this.lastError = error instanceof Error ? error.message : "tool call failed";
      return { text: "God's Eye View data is unavailable.", isError: true };
    }
  }

  async close(): Promise<void> {
    this.available = false;
    if (!this.child) return;
    this.child.kill();
    this.child = null;
  }

  private async start(): Promise<void> {
    await this.close();
    const script = join(this.options.checkout, "server/mcp/stdio.js");
    const child = spawn(
      this.options.node,
      [script, "--api-base", this.options.apiBase],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    this.child = child;
    child.stderr.on("data", () => {
      // GEV diagnostics stay on its stderr; we do not log tool arguments.
    });
    child.on("exit", () => {
      this.available = false;
      this.child = null;
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("GEV MCP exited"));
      }
      this.pending.clear();
    });

    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (!line.trim()) return;
      let message: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (typeof message.id !== "number") return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message || "MCP error"));
      else pending.resolve(message.result);
    });

    await this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "gev-assistant", version: "0.1.0" },
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    this.available = true;
    this.lastError = null;
  }

  private request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const child = this.child;
    if (!child) return Promise.reject(new Error("GEV MCP is not running"));
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${method} timed out`));
      }, this.options.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${payload}\n`);
    });
  }
}
