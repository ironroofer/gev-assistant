export type RouteName =
  | "deterministic"
  | "local"
  | "complex"
  | "second_opinion"
  | "grok_bot";

export type ForcedRoute = RouteName | "auto";

export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ChatMessage {
  role: ChatRole;
  content: string;
  private?: boolean;
  source?: "grok_bot";
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
}

export type ToolDestination = "local" | "grok" | "third" | "chatgpt" | "grok_bot";

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  private?: boolean;
  source: "gev" | "module" | "builtin";
}

export interface ToolResult {
  name: string;
  ok: boolean;
  text: string;
  private: boolean;
  unavailable?: boolean;
  source: "gev" | "module" | "builtin";
  fetched_at: string;
  data_time: string;
  cached: boolean;
}

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
}

export interface ModelRequest {
  messages: ChatMessage[];
  tools: ToolSpec[];
  thinking: boolean;
  speech: boolean;
  stream: boolean;
  max_tokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}

export interface ModelResponse {
  text: string;
  tool_calls: ToolCall[];
  usage: TokenUsage;
  model: string;
  raw_finish?: string;
}

export interface AdapterStatus {
  id: string;
  kind: string;
  enabled: boolean;
  ready: boolean;
  reason: string;
  cloud: boolean;
}

export interface ModelAdapter {
  id: string;
  cloud: boolean;
  billing: "none" | "api_key" | "chatgpt_plan";
  status(): Promise<AdapterStatus>;
  complete(request: ModelRequest): Promise<ModelResponse>;
}

export interface RouteDecision {
  route: RouteName;
  reason: string;
  thinking: boolean;
  forced: boolean;
}

export interface CloudCost {
  usd: number;
  plan_requests: number;
  billing: "none" | "api_key" | "chatgpt_plan";
}

export interface AskRequest {
  conversation_id: string;
  text: string;
  stream?: boolean;
  route?: ForcedRoute;
  speech?: boolean;
  private?: boolean;
  grok_bot_action?: "connect" | "disconnect";
}

export interface AskMetadata {
  conversation_id: string;
  route: RouteName;
  intended_route: RouteName;
  model: string | null;
  adapter: string | null;
  reason: string;
  tools_used: string[];
  elapsed_ms: number;
  cloud_cost: CloudCost;
  thinking: boolean;
  fallback: { from: string; to: string; reason: string } | null;
  speech: boolean;
  private: boolean;
  gev_available: boolean;
  grok_bot_connected: boolean;
  grok_bot_pending: boolean;
  grok_bot_request_id: string | null;
  grok_bot_runs: { used: number; limit: number };
}

export interface AskResponse {
  text: string;
  metadata: AskMetadata;
}

export interface ThinkingConfig {
  strategy: "chat_template_kwargs" | "reasoning_effort" | "both";
  enable_thinking_key: string;
  reasoning_effort_on: string;
  reasoning_effort_off: string;
}

export interface OpenAICompatConfig {
  enabled: boolean;
  kind: "openai_compatible";
  base_url: string;
  model: string;
  api_key_env?: string;
  token_file?: string;
  pinned_cert_file?: string;
  monthly_spend_cap_usd?: number;
  input_usd_per_million?: number;
  output_usd_per_million?: number;
  timeout_ms: number;
  thinking?: ThinkingConfig;
}

export interface ChatGPTPlanConfig {
  enabled: boolean;
  kind: "chatgpt_plan";
  preferred_model: string;
  auth_issuer: string;
  api_base: string;
  redirect_path: string;
  agent_name: string;
  timeout_ms: number;
  authorization_endpoint?: string;
  token_endpoint?: string;
  revocation_endpoint?: string;
  jwks_uri?: string;
}

export interface GrokBotReplyConfig {
  enabled: boolean;
  bind: string;
  port: number;
  path: string;
  token_env: string;
  allowed_hosts: string[];
  max_tool_calls_per_request: number;
  max_tool_calls_per_minute: number;
}

export interface PrivacyDestinations {
  grok: boolean;
  third: boolean;
  chatgpt: boolean;
  grok_bot: boolean;
}

export interface GrokBotConfig {
  enabled: boolean;
  webhook_url_env: string;
  webhook_key_env: string;
  wait_ms: number;
  request_ttl_ms: number;
  max_context_messages: number;
  max_context_chars: number;
  max_reply_chars: number;
  max_progress_chars: number;
  max_runs_per_hour: number;
  webhook_timeout_ms: number;
  reply: GrokBotReplyConfig;
}

export interface AppConfig {
  bind: string;
  port: number;
  allowed_hosts: string[];
  data_dir: string;
  log_contents: boolean;
  gev: {
    checkout: string;
    api_base: string;
    node: string;
  };
  routing: {
    complex_target: "grok" | "chatgpt" | "third" | "local";
    second_opinion_target: "grok" | "chatgpt" | "third" | "local";
    complex_min_chars: number;
    complex_min_words: number;
  };
  privacy: {
    allow_private_cloud: boolean;
    allow_private: PrivacyDestinations;
  };
  home: {
    label: string;
    latitude: number | null;
    longitude: number | null;
    radius_miles: number;
  };
  alerts: {
    nws_state_area: string;
    nws_state_label: string;
    nws_local_zones: string[];
    nws_local_label: string;
  };
  tools: {
    allowlist: string[];
    private_tools: string[];
    max_rounds: number;
  local_planner?: boolean;
    max_result_chars: number;
    timeout_ms: number;
    cache_ttl_ms: number;
    modules_dir: string;
  };
  models: {
    local: OpenAICompatConfig;
    grok: OpenAICompatConfig;
    third: OpenAICompatConfig;
    chatgpt: ChatGPTPlanConfig;
  };
  grok_bot: GrokBotConfig;
}
