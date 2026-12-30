import { fetchWithTimeout, iterateSse, joinUrl, readJson } from "../http-util.ts";
import { ChatGPTOAuth, planUsageEnabled } from "../chatgpt/oauth.ts";
import type { CredentialStore } from "../chatgpt/store.ts";
import type {
  AdapterStatus,
  ChatGPTPlanConfig,
  ChatMessage,
  ModelAdapter,
  ModelRequest,
  ModelResponse,
  ToolCall,
  ToolSpec,
} from "../types.ts";

export class PlanLimitError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export class MissingModelError extends Error {
  readonly available: Array<{ slug: string; display_name: string }>;
  constructor(preferred: string, available: Array<{ slug: string; display_name: string }>) {
    super(
      `preferred model ${preferred} is not offered by this ChatGPT account. Available: ${
        available.map((item) => `${item.slug} (${item.display_name})`).join(", ") || "none"
      }`,
    );
    this.available = available;
  }
}

interface ListedModel {
  slug: string;
  display_name: string;
  visibility?: string;
}

function toResponsesInput(messages: ChatMessage[]): Record<string, unknown>[] {
  const input: Record<string, unknown>[] = [];
  for (const message of messages) {
    if (message.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: message.tool_call_id,
        output: message.content,
      });
      continue;
    }
    if (message.tool_calls?.length) {
      if (message.content) {
        input.push({ role: "assistant", content: message.content });
      }
      for (const call of message.tool_calls) {
        input.push({
          type: "function_call",
          call_id: call.id,
          name: call.name,
          arguments: call.arguments,
        });
      }
      continue;
    }
    if (message.role === "system" || message.role === "user" || message.role === "assistant") {
      input.push({ role: message.role, content: message.content });
    }
  }
  return input;
}

function toResponsesTools(tools: ToolSpec[]): Record<string, unknown>[] {
  return tools.map((tool) => ({
    type: "function",
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
  }));
}

export class ChatGPTPlanAdapter implements ModelAdapter {
  readonly id = "chatgpt";
  readonly cloud = true;
  readonly billing = "chatgpt_plan" as const;
  private cachedModels: ListedModel[] | null = null;

  constructor(
    private readonly config: ChatGPTPlanConfig,
    private readonly store: CredentialStore,
    private readonly oauth: ChatGPTOAuth,
  ) {}

  async status(): Promise<AdapterStatus> {
    if (!this.config.enabled) {
      return {
        id: this.id,
        kind: "chatgpt_plan",
        enabled: false,
        ready: false,
        reason: "disabled in config",
        cloud: true,
      };
    }
    const creds = this.store.load();
    if (!creds) {
      return {
        id: this.id,
        kind: "chatgpt_plan",
        enabled: true,
        ready: false,
        reason: "not signed in",
        cloud: true,
      };
    }
    if (!planUsageEnabled(creds)) {
      return {
        id: this.id,
        kind: "chatgpt_plan",
        enabled: true,
        ready: false,
        reason: "signed in without chatgpt.tokens.use.direct",
        cloud: true,
      };
    }
    try {
      await this.resolveModel();
      return {
        id: this.id,
        kind: "chatgpt_plan",
        enabled: true,
        ready: true,
        reason: "ready",
        cloud: true,
      };
    } catch (error) {
      return {
        id: this.id,
        kind: "chatgpt_plan",
        enabled: true,
        ready: false,
        reason: error instanceof Error ? error.message : "unavailable",
        cloud: true,
      };
    }
  }

  async listModels(): Promise<ListedModel[]> {
    const token = await this.oauth.getAccessToken();
    const response = await fetchWithTimeout(
      joinUrl(this.config.api_base, "models"),
      { headers: { authorization: `Bearer ${token}` } },
      10000,
    );
    const json = (await readJson(response)) as { models?: ListedModel[]; data?: ListedModel[] };
    if (!response.ok) {
      throw new Error(`model list failed (${response.status})`);
    }
    const models = (json.models ?? json.data ?? []).filter(
      (item) => !item.visibility || item.visibility === "list",
    );
    this.cachedModels = models;
    return models;
  }

  async resolveModel(): Promise<string> {
    const models = this.cachedModels ?? (await this.listModels());
    const preferred = this.config.preferred_model;
    if (!models.some((item) => item.slug === preferred)) {
      throw new MissingModelError(
        preferred,
        models.map((item) => ({ slug: item.slug, display_name: item.display_name || item.slug })),
      );
    }
    return preferred;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    if (!this.config.enabled) throw new Error("chatgpt adapter is disabled");
    const creds = this.store.load();
    if (!planUsageEnabled(creds)) throw new Error("ChatGPT plan usage is not authorized");
    const model = await this.resolveModel();
    const token = await this.oauth.getAccessToken();
    const body: Record<string, unknown> = {
      model,
      input: toResponsesInput(request.messages),
      store: false,
      stream: true,
    };
    if (request.tools.length) body.tools = toResponsesTools(request.tools);

    const response = await fetchWithTimeout(
      joinUrl(this.config.api_base, "responses"),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
      this.config.timeout_ms,
      request.signal,
    );

    if (!response.ok) {
      const errBody = (await readJson(response)) as {
        error?: { code?: string; message?: string };
        detail?: string;
      };
      const code = errBody.error?.code;
      if (
        code === "subscription_sharing_usage_limit_exceeded" ||
        code === "subscription_sharing_usage_unavailable"
      ) {
        throw new PlanLimitError(
          code,
          `${code}: ChatGPT plan usage is limited. See ChatGPT Settings → Usage.`,
        );
      }
      throw new Error(
        `ChatGPT plan request failed (${response.status}${code ? ` ${code}` : ""}): ${
          errBody.error?.message || errBody.detail || "unknown error"
        }`,
      );
    }

    return this.readStream(response, request, model);
  }

  private async readStream(
    response: Response,
    request: ModelRequest,
    model: string,
  ): Promise<ModelResponse> {
    let text = "";
    let completed = false;
    const tool_calls: ToolCall[] = [];
    let usage = { input_tokens: 0, output_tokens: 0 };

    for await (const data of iterateSse(response)) {
      if (!data || data === "[DONE]") continue;
      let event: {
        type?: string;
        delta?: string;
        response?: {
          error?: { code?: string; message?: string };
          usage?: { input_tokens?: number; output_tokens?: number };
          output?: Array<{
            type?: string;
            call_id?: string;
            name?: string;
            arguments?: string;
            content?: Array<{ type?: string; text?: string }>;
          }>;
        };
        item?: {
          type?: string;
          call_id?: string;
          name?: string;
          arguments?: string;
        };
      };
      try {
        event = JSON.parse(data);
      } catch {
        continue;
      }
      if (event.type === "response.output_text.delta" && event.delta) {
        text += event.delta;
        request.onDelta?.(event.delta);
      }
      if (event.type === "response.output_item.done" && event.item?.type === "function_call") {
        tool_calls.push({
          id: event.item.call_id || `call_${tool_calls.length}`,
          name: event.item.name || "",
          arguments: event.item.arguments || "{}",
        });
      }
      if (event.type === "response.failed") {
        const code = event.response?.error?.code || "unknown_error";
        if (
          code === "subscription_sharing_usage_limit_exceeded" ||
          code === "subscription_sharing_usage_unavailable"
        ) {
          throw new PlanLimitError(
            code,
            `${code}: ChatGPT plan usage is limited. See ChatGPT Settings → Usage.`,
          );
        }
        throw new Error(`ChatGPT response failed: ${code}`);
      }
      if (event.type === "response.incomplete") {
        throw new Error("ChatGPT response incomplete");
      }
      if (event.type === "error") {
        throw new Error("ChatGPT stream error");
      }
      if (event.type === "response.completed") {
        completed = true;
        if (event.response?.usage) {
          usage = {
            input_tokens: event.response.usage.input_tokens ?? 0,
            output_tokens: event.response.usage.output_tokens ?? 0,
          };
        }
        for (const item of event.response?.output ?? []) {
          if (item.type === "function_call" && item.name) {
            if (!tool_calls.some((call) => call.id === item.call_id)) {
              tool_calls.push({
                id: item.call_id || `call_${tool_calls.length}`,
                name: item.name,
                arguments: item.arguments || "{}",
              });
            }
          }
          if (!text && item.content) {
            text = item.content.map((part) => part.text || "").join("");
          }
        }
      }
    }

    if (!completed) throw new Error("ChatGPT stream ended without response.completed");
    return { text, tool_calls: tool_calls.filter((call) => call.name), usage, model };
  }
}
