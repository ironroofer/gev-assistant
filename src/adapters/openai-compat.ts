import { fetchWithTimeout, iterateSse, joinUrl, readJson } from "../http-util.ts";
import { pinnedFetch, relayToken } from "../pinned-http.ts";
import type {
  AdapterStatus,
  ChatMessage,
  ModelAdapter,
  ModelRequest,
  ModelResponse,
  OpenAICompatConfig,
  ToolCall,
  ToolSpec,
} from "../types.ts";

export interface OpenAICompatOptions {
  id: string;
  cloud: boolean;
  config: OpenAICompatConfig;
  apiKey?: string;
}

function toOpenAIMessages(messages: ChatMessage[]): Record<string, unknown>[] {
  return messages.map((message) => {
    const out: Record<string, unknown> = { role: message.role, content: message.content };
    if (message.tool_call_id) out.tool_call_id = message.tool_call_id;
    if (message.name) out.name = message.name;
    if (message.tool_calls) {
      out.tool_calls = message.tool_calls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      }));
    }
    return out;
  });
}

function toOpenAITools(tools: ToolSpec[]): Record<string, unknown>[] {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));
}

function parseToolCalls(raw: unknown): ToolCall[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item, index) => {
      const call = item as {
        id?: string;
        function?: { name?: string; arguments?: string };
      };
      if (!call.function?.name) return null;
      return {
        id: call.id || `call_${index}`,
        name: call.function.name,
        arguments: call.function.arguments || "{}",
      };
    })
    .filter((item): item is ToolCall => item !== null);
}

export class OpenAICompatAdapter implements ModelAdapter {
  readonly id: string;
  readonly cloud: boolean;
  readonly billing: "none" | "api_key";
  private readonly config: OpenAICompatConfig;
  private readonly apiKey?: string;

  private request(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Response> {
    if (this.config.pinned_cert_file) {
      return pinnedFetch(url, init, timeoutMs, this.config.pinned_cert_file, signal);
    }
    return fetchWithTimeout(url, init, timeoutMs, signal);
  }

  private authHeaders(): Record<string, string> {
    const token = this.apiKey ?? relayToken(this.config.token_file);
    return token ? { authorization: "Bearer " + token } : {};
  }

  constructor(options: OpenAICompatOptions) {
    this.id = options.id;
    this.cloud = options.cloud;
    this.billing = options.cloud ? "api_key" : "none";
    this.config = options.config;
    this.apiKey = options.apiKey;
  }

  async status(): Promise<AdapterStatus> {
    if (!this.config.enabled) {
      return {
        id: this.id,
        kind: "openai_compatible",
        enabled: false,
        ready: false,
        reason: "disabled in config",
        cloud: this.cloud,
      };
    }
    if (this.cloud && !this.apiKey) {
      return {
        id: this.id,
        kind: "openai_compatible",
        enabled: true,
        ready: false,
        reason: `missing environment key ${this.config.api_key_env ?? "API_KEY"}`,
        cloud: true,
      };
    }
    try {
      const headers = this.authHeaders();
      const response = await this.request(
        joinUrl(this.config.base_url, "models"),
        { headers },
        4000,
      );
      if (!response.ok) {
        return {
          id: this.id,
          kind: "openai_compatible",
          enabled: true,
          ready: false,
          reason: `unreachable (${response.status})`,
          cloud: this.cloud,
        };
      }
      return {
        id: this.id,
        kind: "openai_compatible",
        enabled: true,
        ready: true,
        reason: "ready",
        cloud: this.cloud,
      };
    } catch {
      return {
        id: this.id,
        kind: "openai_compatible",
        enabled: this.config.enabled,
        ready: false,
        reason: "unreachable",
        cloud: this.cloud,
      };
    }
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    if (!this.config.enabled) throw new Error(`${this.id} is disabled`);
    if (this.cloud && !this.apiKey) throw new Error(`${this.id} has no API key`);

    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: toOpenAIMessages(request.messages),
      stream: request.stream,
    };
    if (request.tools.length) {
      body.tools = toOpenAITools(request.tools);
      body.tool_choice = "auto";
    }
    if (typeof request.max_tokens === "number") body.max_tokens = request.max_tokens;
    if (typeof request.temperature === "number") body.temperature = request.temperature;
    if (this.config.thinking) {
      const thinking = this.config.thinking;
      if (thinking.strategy === "chat_template_kwargs" || thinking.strategy === "both") {
        body.chat_template_kwargs = { [thinking.enable_thinking_key]: request.thinking };
      }
      if (thinking.strategy === "reasoning_effort" || thinking.strategy === "both") {
        body.reasoning_effort = request.thinking
          ? thinking.reasoning_effort_on
          : thinking.reasoning_effort_off;
      }
    }

    const headers: Record<string, string> = { "content-type": "application/json", ...this.authHeaders() };

    const response = await this.request(
      joinUrl(this.config.base_url, "chat/completions"),
      { method: "POST", headers, body: JSON.stringify(body) },
      this.config.timeout_ms,
      request.signal,
    );
    if (!response.ok) {
      const errBody = await readJson(response);
      throw new Error(`${this.id} request failed (${response.status}): ${JSON.stringify(errBody)}`);
    }

    if (request.stream) return this.readStream(response, request);
    const json = (await readJson(response)) as {
      choices?: Array<{
        message?: { content?: string; tool_calls?: unknown };
        finish_reason?: string;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      model?: string;
    };
    const choice = json.choices?.[0];
    const text = choice?.message?.content ?? "";
    if (text && request.onDelta) request.onDelta(text);
    return {
      text,
      tool_calls: parseToolCalls(choice?.message?.tool_calls),
      usage: {
        input_tokens: json.usage?.prompt_tokens ?? 0,
        output_tokens: json.usage?.completion_tokens ?? 0,
      },
      model: json.model || this.config.model,
      raw_finish: choice?.finish_reason,
    };
  }

  private async readStream(response: Response, request: ModelRequest): Promise<ModelResponse> {
    let text = "";
    const toolAcc = new Map<number, { id: string; name: string; arguments: string }>();
    let usage = { input_tokens: 0, output_tokens: 0 };
    let model = this.config.model;
    let finish: string | undefined;
    for await (const data of iterateSse(response)) {
      if (data === "[DONE]") break;
      let parsed: {
        model?: string;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        choices?: Array<{
          delta?: {
            content?: string;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
          finish_reason?: string;
        }>;
      };
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      if (parsed.model) model = parsed.model;
      if (parsed.usage) {
        usage = {
          input_tokens: parsed.usage.prompt_tokens ?? usage.input_tokens,
          output_tokens: parsed.usage.completion_tokens ?? usage.output_tokens,
        };
      }
      const choice = parsed.choices?.[0];
      if (choice?.finish_reason) finish = choice.finish_reason;
      const delta = choice?.delta?.content;
      if (delta) {
        text += delta;
        request.onDelta?.(delta);
      }
      for (const call of choice?.delta?.tool_calls ?? []) {
        const index = call.index ?? 0;
        const current = toolAcc.get(index) ?? { id: "", name: "", arguments: "" };
        if (call.id) current.id = call.id;
        if (call.function?.name) current.name += call.function.name;
        if (call.function?.arguments) current.arguments += call.function.arguments;
        toolAcc.set(index, current);
      }
    }
    const tool_calls = [...toolAcc.values()]
      .filter((call) => call.name)
      .map((call, index) => ({
        id: call.id || `call_${index}`,
        name: call.name,
        arguments: call.arguments || "{}",
      }));
    return { text, tool_calls, usage, model, raw_finish: finish };
  }
}
