import { mkdirSync } from "node:fs";
import { OpenAICompatAdapter } from "./adapters/openai-compat.ts";
import { ChatGPTPlanAdapter } from "./adapters/chatgpt-plan.ts";
import { ChatGPTOAuth } from "./chatgpt/oauth.ts";
import { CredentialStore } from "./chatgpt/store.ts";
import { ConversationStore } from "./conversation.ts";
import { AssistantEngine } from "./engine.ts";
import { GrokBotAdapter } from "./grok-bot/adapter.ts";
import { GrokBotHourlyCap } from "./grok-bot/hourly.ts";
import { GrokBotMailbox } from "./grok-bot/mailbox.ts";
import { startGrokBotReplyServer } from "./grok-bot/reply-server.ts";
import { DisplayHub } from "./display/hub.ts";
import { createLogger } from "./log.ts";
import { SpendTracker } from "./spend.ts";
import { McpClient } from "./tools/mcp-client.ts";
import { ToolRegistry } from "./tools/registry.ts";
import type { AppConfig, ModelAdapter } from "./types.ts";

export interface Runtime {
  config: AppConfig;
  engine: AssistantEngine;
  oauth: ChatGPTOAuth;
  store: CredentialStore;
  tools: ToolRegistry;
  display: DisplayHub;
  adapters: Record<string, ModelAdapter>;
  logger: ReturnType<typeof createLogger>;
  grokBotReplyPort: number | null;
  close(): Promise<void>;
}

function envKey(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const value = process.env[name];
  return value && value.trim() ? value : undefined;
}

export async function createRuntime(config: AppConfig): Promise<Runtime> {
  mkdirSync(config.data_dir, { recursive: true, mode: 0o700 });
  const logger = createLogger({ logContents: config.log_contents });
  const store = new CredentialStore(config.data_dir);
  store.hostId();
  const oauth = new ChatGPTOAuth(config.models.chatgpt, store);
  const mcp = new McpClient({
    checkout: config.gev.checkout,
    apiBase: config.gev.api_base,
    node: config.gev.node,
    timeoutMs: config.tools.timeout_ms,
  });
  const tools = new ToolRegistry(config, mcp);
  const display = new DisplayHub(config.gev.api_base);
  tools.display = display;
  await tools.loadModules();
  const adapters: Record<string, ModelAdapter> = {
    local: new OpenAICompatAdapter({
      id: "local",
      cloud: false,
      config: config.models.local,
    }),
    grok: new OpenAICompatAdapter({
      id: "grok",
      cloud: true,
      config: config.models.grok,
      apiKey: envKey(config.models.grok.api_key_env),
    }),
    third: new OpenAICompatAdapter({
      id: "third",
      cloud: true,
      config: config.models.third,
      apiKey: envKey(config.models.third.api_key_env),
    }),
    chatgpt: new ChatGPTPlanAdapter(config.models.chatgpt, store, oauth),
  };

  const conversations = new ConversationStore();
  const mailbox = new GrokBotMailbox(
    config.grok_bot.request_ttl_ms,
    config.grok_bot.max_reply_chars,
    config.grok_bot.max_progress_chars,
  );
  const hourly = new GrokBotHourlyCap(config.data_dir, config.grok_bot.max_runs_per_hour);
  const grokBot = new GrokBotAdapter({
    enabled: config.grok_bot.enabled,
    webhookUrl: envKey(config.grok_bot.webhook_url_env),
    webhookKey: envKey(config.grok_bot.webhook_key_env),
    timeoutMs: config.grok_bot.webhook_timeout_ms,
  });

  let replyServer: { port: number; close: () => Promise<void> } | null = null;
  const engine = new AssistantEngine({
    config,
    conversations,
    tools,
    adapters,
    spend: new SpendTracker(config.data_dir),
    grokBot,
    mailbox,
    hourly,
    replyListenerReady: () => Boolean(replyServer),
  });

  if (config.grok_bot.reply.enabled) {
    const token = envKey(config.grok_bot.reply.token_env);
    if (!token) {
      throw new Error(
        `Grok Bot reply listener requires ${config.grok_bot.reply.token_env} in the environment`,
      );
    }
    replyServer = await startGrokBotReplyServer({
      config: config.grok_bot.reply,
      token,
      mailbox,
      tools,
      maxBodyBytes: Math.max(config.grok_bot.max_reply_chars, config.grok_bot.max_progress_chars, config.tools.max_result_chars) + 4096,
      onReply: (conversationId, requestId, text) => {
        engine.deliverLateReply(conversationId, requestId, text);
      },
      onProgress: (conversationId, requestId, text) => {
        engine.noteProgress(conversationId, requestId, text);
      },
    });
    logger.info("grok bot reply listener", {
      bind: config.grok_bot.reply.bind,
      port: replyServer.port,
      path: config.grok_bot.reply.path,
    });
  }

  return {
    config,
    engine,
    oauth,
    store,
    tools,
    display,
    adapters,
    logger,
    grokBotReplyPort: replyServer?.port ?? null,
    async close() {
      if (replyServer) await replyServer.close();
      await mcp.close();
    },
  };
}
