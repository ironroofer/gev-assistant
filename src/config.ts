import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { resolveFrom } from "./paths.ts";
import type {
  AppConfig,
  ChatGPTPlanConfig,
  GrokBotConfig,
  OpenAICompatConfig,
} from "./types.ts";

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Config ${name} must be a non-empty string`);
  }
  return value;
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function openaiModel(raw: unknown, name: string, defaults: OpenAICompatConfig, baseDir = "."): OpenAICompatConfig {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const thinkingRaw =
    obj.thinking && typeof obj.thinking === "object"
      ? (obj.thinking as Record<string, unknown>)
      : undefined;
  return {
    enabled: asBool(obj.enabled, defaults.enabled),
    kind: "openai_compatible",
    base_url: typeof obj.base_url === "string" ? obj.base_url : defaults.base_url,
    model: typeof obj.model === "string" ? obj.model : defaults.model,
    api_key_env: typeof obj.api_key_env === "string" ? obj.api_key_env : defaults.api_key_env,
    token_file: typeof obj.token_file === "string" ? resolveFrom(baseDir, obj.token_file) : defaults.token_file,
    pinned_cert_file:
      typeof obj.pinned_cert_file === "string" ? resolveFrom(baseDir, obj.pinned_cert_file) : defaults.pinned_cert_file,
    monthly_spend_cap_usd: asNumber(obj.monthly_spend_cap_usd, defaults.monthly_spend_cap_usd ?? 0),
    input_usd_per_million: asNumber(obj.input_usd_per_million, defaults.input_usd_per_million ?? 0),
    output_usd_per_million: asNumber(obj.output_usd_per_million, defaults.output_usd_per_million ?? 0),
    timeout_ms: asNumber(obj.timeout_ms, defaults.timeout_ms),
    thinking: defaults.thinking
      ? {
          strategy:
            thinkingRaw?.strategy === "chat_template_kwargs" ||
            thinkingRaw?.strategy === "reasoning_effort" ||
            thinkingRaw?.strategy === "both"
              ? thinkingRaw.strategy
              : defaults.thinking.strategy,
          enable_thinking_key:
            typeof thinkingRaw?.enable_thinking_key === "string"
              ? thinkingRaw.enable_thinking_key
              : defaults.thinking.enable_thinking_key,
          reasoning_effort_on:
            typeof thinkingRaw?.reasoning_effort_on === "string"
              ? thinkingRaw.reasoning_effort_on
              : defaults.thinking.reasoning_effort_on,
          reasoning_effort_off:
            typeof thinkingRaw?.reasoning_effort_off === "string"
              ? thinkingRaw.reasoning_effort_off
              : defaults.thinking.reasoning_effort_off,
        }
      : undefined,
  };
}

function chatgptModel(raw: unknown, defaults: ChatGPTPlanConfig): ChatGPTPlanConfig {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    enabled: asBool(obj.enabled, defaults.enabled),
    kind: "chatgpt_plan",
    preferred_model:
      typeof obj.preferred_model === "string" ? obj.preferred_model : defaults.preferred_model,
    auth_issuer: typeof obj.auth_issuer === "string" ? obj.auth_issuer : defaults.auth_issuer,
    api_base: typeof obj.api_base === "string" ? obj.api_base : defaults.api_base,
    redirect_path: typeof obj.redirect_path === "string" ? obj.redirect_path : defaults.redirect_path,
    agent_name: typeof obj.agent_name === "string" ? obj.agent_name : defaults.agent_name,
    timeout_ms: asNumber(obj.timeout_ms, defaults.timeout_ms),
    authorization_endpoint:
      typeof obj.authorization_endpoint === "string" ? obj.authorization_endpoint : undefined,
    token_endpoint: typeof obj.token_endpoint === "string" ? obj.token_endpoint : undefined,
    revocation_endpoint:
      typeof obj.revocation_endpoint === "string" ? obj.revocation_endpoint : undefined,
    jwks_uri: typeof obj.jwks_uri === "string" ? obj.jwks_uri : undefined,
  };
}

export function defaultConfig(): AppConfig {
  return {
    bind: "127.0.0.1",
    port: 8787,
    allowed_hosts: ["127.0.0.1", "localhost"],
    data_dir: "~/.config/gev-assistant",
    log_contents: false,
    gev: {
      checkout: "",
      api_base: "http://127.0.0.1:4173",
      node: "node",
    },
    routing: {
      complex_target: "chatgpt",
      second_opinion_target: "chatgpt",
      complex_min_chars: 400,
      complex_min_words: 80,
    },
    privacy: {
      allow_private_cloud: false,
      allow_private: { grok: false, third: false, chatgpt: false, grok_bot: false },
    },
    voice: {
      enabled: false,
      whisper_url: "http://127.0.0.1:8178",
      timeout_ms: 30_000,
      max_clip_seconds: 20,
      max_bytes: 700_000,
      prompt:
        "Jarvis, God's Eye View, weather, power outages, earthquakes, cyber advisories, Cuba, Houston, Texas, California, CISA.",
    },
    alerts: {
      nws_state_area: "TX",
      nws_state_label: "Texas",
      nws_local_zones: [],
      nws_local_label: "the configured local zones",
    },
    home: {
      label: "HOME_PLACEHOLDER",
      latitude: null,
      longitude: null,
      radius_miles: 20,
    },
    tools: {
      allowlist: [
        "get_earthquakes",
        "get_active_fires",
        "get_recent_launches",
        "aircraft_in_area",
        "find_aircraft",
        "get_aircraft_track",
        "get_aircraft_info",
        "vessels_in_area",
        "find_vessel",
        "get_vessel_track",
        "next_satellite_pass",
        "satellites_overhead",
        "get_traffic_flow",
        "find_submarine_cables",
        "find_infrastructure",
        "get_cyclones",
        "get_fire_perimeters",
        "get_terrain_height",
        "find_military_installations",
        "get_map_features",
        "situation_brief",
        "military_awareness",
        "echo_note",
        "get_news",
        "show_on_map",
        "get_power_outages",
        "get_internet_outages",
        "get_cyber_advisories",
        "get_cloudflare_radar",
        "get_local_dispatch",
        "get_nws_alerts",
        "get_ipaws_archive",
      ],
      private_tools: ["find_cctv_cameras", "find_alpr_cameras", "get_cctv_snapshot"],
      max_rounds: 6,
      max_result_chars: 8000,
      timeout_ms: 15000,
      cache_ttl_ms: 30000,
      modules_dir: "./tools/modules",
    },
    models: {
      local: {
        enabled: true,
        kind: "openai_compatible",
        base_url: "http://127.0.0.1:8081/v1",
        model: "qwen4-ud-iq2xxs",
        timeout_ms: 120000,
        thinking: {
          strategy: "both",
          enable_thinking_key: "enable_thinking",
          reasoning_effort_on: "medium",
          reasoning_effort_off: "none",
        },
      },
      grok: {
        enabled: false,
        kind: "openai_compatible",
        base_url: "https://api.x.ai/v1",
        model: "grok-4",
        api_key_env: "XAI_API_KEY",
        monthly_spend_cap_usd: 5,
        input_usd_per_million: 3,
        output_usd_per_million: 15,
        timeout_ms: 120000,
      },
      third: {
        enabled: false,
        kind: "openai_compatible",
        base_url: "https://api.openai.com/v1",
        model: "gpt-4.1",
        api_key_env: "THIRD_MODEL_API_KEY",
        monthly_spend_cap_usd: 5,
        input_usd_per_million: 2,
        output_usd_per_million: 8,
        timeout_ms: 120000,
      },
      chatgpt: {
        enabled: false,
        kind: "chatgpt_plan",
        preferred_model: "gpt-6.3-astra",
        auth_issuer: "https://auth.openai.com",
        api_base: "https://api.openai.com/v1",
        redirect_path: "/auth/callback",
        agent_name: "gev-assistant",
        timeout_ms: 120000,
      },
    },
    grok_bot: {
      enabled: false,
      webhook_url_env: "GROK_BOT_WEBHOOK_URL",
      webhook_key_env: "GROK_BOT_WEBHOOK_KEY",
      wait_ms: 45000,
      request_ttl_ms: 600000,
      max_context_messages: 8,
      max_context_chars: 4000,
      max_reply_chars: 8000,
      max_progress_chars: 500,
      max_runs_per_hour: 30,
      webhook_timeout_ms: 15000,
      reply: {
        enabled: false,
        bind: "127.0.0.1",
        port: 8791,
        path: "/mcp",
        token_env: "GROK_BOT_REPLY_TOKEN",
        allowed_hosts: ["127.0.0.1", "localhost"],
        max_tool_calls_per_request: 8,
        max_tool_calls_per_minute: 30,
      },
    },
  };
}

function grokBotConfig(raw: unknown, defaults: GrokBotConfig): GrokBotConfig {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const replyRaw =
    obj.reply && typeof obj.reply === "object" ? (obj.reply as Record<string, unknown>) : {};
  const allowed = Array.isArray(replyRaw.allowed_hosts)
    ? replyRaw.allowed_hosts.filter((item): item is string => typeof item === "string")
    : defaults.reply.allowed_hosts;
  return {
    enabled: asBool(obj.enabled, defaults.enabled),
    webhook_url_env:
      typeof obj.webhook_url_env === "string" ? obj.webhook_url_env : defaults.webhook_url_env,
    webhook_key_env:
      typeof obj.webhook_key_env === "string" ? obj.webhook_key_env : defaults.webhook_key_env,
    wait_ms: asNumber(obj.wait_ms, defaults.wait_ms),
    request_ttl_ms: asNumber(obj.request_ttl_ms, defaults.request_ttl_ms),
    max_context_messages: asNumber(obj.max_context_messages, defaults.max_context_messages),
    max_context_chars: asNumber(obj.max_context_chars, defaults.max_context_chars),
    max_reply_chars: asNumber(obj.max_reply_chars, defaults.max_reply_chars),
    max_progress_chars: asNumber(obj.max_progress_chars, defaults.max_progress_chars),
    max_runs_per_hour: asNumber(obj.max_runs_per_hour, defaults.max_runs_per_hour),
    webhook_timeout_ms: asNumber(obj.webhook_timeout_ms, defaults.webhook_timeout_ms),
    reply: {
      enabled: asBool(replyRaw.enabled, defaults.reply.enabled),
      bind: typeof replyRaw.bind === "string" ? replyRaw.bind : defaults.reply.bind,
      port: asNumber(replyRaw.port, defaults.reply.port),
      path: typeof replyRaw.path === "string" ? replyRaw.path : defaults.reply.path,
      token_env: typeof replyRaw.token_env === "string" ? replyRaw.token_env : defaults.reply.token_env,
      allowed_hosts: allowed.length ? allowed : defaults.reply.allowed_hosts,
      max_tool_calls_per_request: asNumber(
        replyRaw.max_tool_calls_per_request,
        defaults.reply.max_tool_calls_per_request,
      ),
      max_tool_calls_per_minute: asNumber(
        replyRaw.max_tool_calls_per_minute,
        defaults.reply.max_tool_calls_per_minute,
      ),
    },
  };
}

export function loadConfig(path: string): AppConfig {
  const defaults = defaultConfig();
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  const baseDir = dirname(resolve(path));
  const gev = raw.gev && typeof raw.gev === "object" ? (raw.gev as Record<string, unknown>) : {};
  const routing =
    raw.routing && typeof raw.routing === "object" ? (raw.routing as Record<string, unknown>) : {};
  const privacy =
    raw.privacy && typeof raw.privacy === "object" ? (raw.privacy as Record<string, unknown>) : {};
  const tools = raw.tools && typeof raw.tools === "object" ? (raw.tools as Record<string, unknown>) : {};
  const models =
    raw.models && typeof raw.models === "object" ? (raw.models as Record<string, unknown>) : {};
  const grokBot = raw.grok_bot;
  const voiceRaw =
    raw.voice && typeof raw.voice === "object" ? (raw.voice as Record<string, unknown>) : {};

  const bind = typeof raw.bind === "string" ? raw.bind : defaults.bind;
  const allowed = Array.isArray(raw.allowed_hosts)
    ? raw.allowed_hosts.filter((item): item is string => typeof item === "string")
    : defaults.allowed_hosts;

  const config: AppConfig = {
    bind,
    port: asNumber(raw.port, defaults.port),
    allowed_hosts: allowed.length ? allowed : defaults.allowed_hosts,
    data_dir: resolveFrom(baseDir, typeof raw.data_dir === "string" ? raw.data_dir : defaults.data_dir),
    log_contents: asBool(raw.log_contents, false),
    gev: {
      checkout: typeof gev.checkout === "string" ? resolveFrom(baseDir, gev.checkout) : "",
      api_base: typeof gev.api_base === "string" ? gev.api_base : defaults.gev.api_base,
      node: typeof gev.node === "string" ? gev.node : defaults.gev.node,
    },
    routing: {
      complex_target:
        routing.complex_target === "grok" ||
        routing.complex_target === "chatgpt" ||
        routing.complex_target === "third" ||
        routing.complex_target === "local"
          ? routing.complex_target
          : defaults.routing.complex_target,
      second_opinion_target:
        routing.second_opinion_target === "grok" ||
        routing.second_opinion_target === "chatgpt" ||
        routing.second_opinion_target === "third" ||
        routing.second_opinion_target === "local"
          ? routing.second_opinion_target
          : defaults.routing.second_opinion_target,
      complex_min_chars: asNumber(routing.complex_min_chars, defaults.routing.complex_min_chars),
      complex_min_words: asNumber(routing.complex_min_words, defaults.routing.complex_min_words),
    },
    privacy: {
      allow_private_cloud: asBool(privacy.allow_private_cloud, false),
      allow_private: {
        grok: asBool(
          privacy.allow_private && typeof privacy.allow_private === "object"
            ? (privacy.allow_private as Record<string, unknown>).grok
            : undefined,
          defaults.privacy.allow_private.grok,
        ),
        third: asBool(
          privacy.allow_private && typeof privacy.allow_private === "object"
            ? (privacy.allow_private as Record<string, unknown>).third
            : undefined,
          defaults.privacy.allow_private.third,
        ),
        chatgpt: asBool(
          privacy.allow_private && typeof privacy.allow_private === "object"
            ? (privacy.allow_private as Record<string, unknown>).chatgpt
            : undefined,
          defaults.privacy.allow_private.chatgpt,
        ),
        grok_bot: asBool(
          privacy.allow_private && typeof privacy.allow_private === "object"
            ? (privacy.allow_private as Record<string, unknown>).grok_bot
            : undefined,
          defaults.privacy.allow_private.grok_bot,
        ),
      },
    },
    voice: {
      enabled: asBool(voiceRaw.enabled, defaults.voice.enabled),
      whisper_url:
        typeof voiceRaw.whisper_url === "string" && voiceRaw.whisper_url.trim()
          ? voiceRaw.whisper_url.trim()
          : defaults.voice.whisper_url,
      timeout_ms: asNumber(voiceRaw.timeout_ms, defaults.voice.timeout_ms),
      max_clip_seconds: asNumber(voiceRaw.max_clip_seconds, defaults.voice.max_clip_seconds),
      max_bytes: asNumber(voiceRaw.max_bytes, defaults.voice.max_bytes),
      prompt: typeof voiceRaw.prompt === "string" ? voiceRaw.prompt : defaults.voice.prompt,
    },
    tools: {
      allowlist: Array.isArray(tools.allowlist)
        ? tools.allowlist.filter((item): item is string => typeof item === "string")
        : defaults.tools.allowlist,
      private_tools: Array.isArray(tools.private_tools)
        ? tools.private_tools.filter((item): item is string => typeof item === "string")
        : defaults.tools.private_tools,
      max_rounds: asNumber(tools.max_rounds, defaults.tools.max_rounds),
      max_result_chars: asNumber(tools.max_result_chars, defaults.tools.max_result_chars),
      timeout_ms: asNumber(tools.timeout_ms, defaults.tools.timeout_ms),
      cache_ttl_ms: asNumber(tools.cache_ttl_ms, defaults.tools.cache_ttl_ms),
      modules_dir: resolveFrom(
        baseDir,
        typeof tools.modules_dir === "string" ? tools.modules_dir : defaults.tools.modules_dir,
      ),
    },
    models: {
      local: openaiModel(models.local, "local", defaults.models.local, baseDir),
      grok: openaiModel(models.grok, "grok", defaults.models.grok, baseDir),
      third: openaiModel(models.third, "third", defaults.models.third, baseDir),
      chatgpt: chatgptModel(models.chatgpt, defaults.models.chatgpt),
    },
    home: homeConfig(raw.home, defaults.home),
    alerts: alertsConfig(raw.alerts, defaults.alerts),
    grok_bot: grokBotConfig(grokBot, defaults.grok_bot),
  };

  requiredString(config.models.local.base_url, "models.local.base_url");
  requiredString(config.models.local.model, "models.local.model");
  return config;
}

function alertsConfig(raw: unknown, fallback: AppConfig["alerts"]): AppConfig["alerts"] {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const str = (value: unknown, fb: string) => (typeof value === "string" && value.trim() ? value.trim() : fb);
  const zones = Array.isArray(obj.nws_local_zones)
    ? obj.nws_local_zones.filter((z): z is string => typeof z === "string" && /^[A-Za-z0-9]+$/.test(z.trim())).map((z) => z.trim().toUpperCase())
    : fallback.nws_local_zones;
  const area = str(obj.nws_state_area, fallback.nws_state_area).toUpperCase();
  return {
    nws_state_area: /^[A-Z]{2}$/.test(area) ? area : fallback.nws_state_area,
    nws_state_label: str(obj.nws_state_label, fallback.nws_state_label),
    nws_local_zones: zones,
    nws_local_label: str(obj.nws_local_label, fallback.nws_local_label),
  };
}

function homeConfig(raw: unknown, fallback: AppConfig["home"]): AppConfig["home"] {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const latitude = typeof obj.latitude === "number" && Number.isFinite(obj.latitude) ? obj.latitude : null;
  const longitude = typeof obj.longitude === "number" && Number.isFinite(obj.longitude) ? obj.longitude : null;
  return {
    label: typeof obj.label === "string" && obj.label.trim() ? obj.label.trim() : fallback.label,
    latitude,
    longitude,
    radius_miles: asNumber(obj.radius_miles, fallback.radius_miles),
  };
}

export function isLoopbackBind(bind: string): boolean {
  return bind === "127.0.0.1" || bind === "::1" || bind === "localhost";
}
