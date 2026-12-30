import type { AppConfig, ChatMessage, ToolDestination } from "./types.ts";

export function conversationIsPrivate(messages: ChatMessage[], requestPrivate: boolean): boolean {
  if (requestPrivate) return true;
  return messages.some((message) => message.private === true);
}

export function destinationMayReceivePrivate(
  config: AppConfig,
  destination: ToolDestination,
): boolean {
  if (destination === "local") return true;
  if (config.privacy.allow_private[destination]) return true;
  // Legacy flag covers the API and ChatGPT adapters only. Grok Bot needs its own permission.
  if (destination !== "grok_bot" && config.privacy.allow_private_cloud) return true;
  return false;
}

export function cloudMayReceive(options: {
  conversationPrivate: boolean;
  allowPrivateCloud: boolean;
}): { allowed: boolean; reason: string } {
  if (options.conversationPrivate && !options.allowPrivateCloud) {
    return {
      allowed: false,
      reason: "private content is blocked from cloud adapters unless privacy.allow_private_cloud is true",
    };
  }
  return { allowed: true, reason: "privacy rule allows this request" };
}

export function destinationMayReceive(options: {
  config: AppConfig;
  destination: ToolDestination;
  requestPrivate: boolean;
}): { allowed: boolean; reason: string } {
  if (!options.requestPrivate || destinationMayReceivePrivate(options.config, options.destination)) {
    return { allowed: true, reason: "privacy rule allows this request" };
  }
  return {
    allowed: false,
    reason: `private content is blocked from ${options.destination} unless privacy.allow_private.${options.destination} is true`,
  };
}

export function grokBotMayReceive(options: {
  requestPrivate: boolean;
  conversationPrivate: boolean;
  allowPrivateCloud: boolean;
  allowPrivateGrokBot?: boolean;
}): { allowed: boolean; reason: string } {
  const allowed = Boolean(options.allowPrivateGrokBot);
  if ((options.requestPrivate || options.conversationPrivate) && !allowed) {
    return {
      allowed: false,
      reason: "private content is blocked from Grok Bot unless privacy.allow_private.grok_bot is true",
    };
  }
  return { allowed: true, reason: "privacy rule allows this Grok Bot request" };
}

export function stripPrivateForCloud(messages: ChatMessage[]): ChatMessage[] {
  return messages.filter((message) => message.private !== true);
}

export function messagesForDestination(
  messages: ChatMessage[],
  config: AppConfig,
  destination: ToolDestination,
): ChatMessage[] {
  const allowPrivate = destinationMayReceivePrivate(config, destination);
  return messages.filter((message) => {
    if (message.source === "grok_bot" && destination !== "local" && destination !== "grok_bot") {
      return config.privacy.allow_private[destination] === true;
    }
    if (message.private && !allowPrivate) return false;
    return true;
  });
}

export function messagesForCloud(messages: ChatMessage[], allowPrivateCloud: boolean): ChatMessage[] {
  return messages.filter((message) => {
    if (message.source === "grok_bot") return false;
    if (message.private && !allowPrivateCloud) return false;
    return true;
  });
}
