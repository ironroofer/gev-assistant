import type { ChatMessage } from "./types.ts";

export interface Conversation {
  id: string;
  messages: ChatMessage[];
  private: boolean;
  grokBot: boolean;
  pendingRequestId: string | null;
  progress: string | null;
  revision: number;
}

export class ConversationStore {
  private readonly items = new Map<string, Conversation>();

  get(id: string): Conversation {
    const existing = this.items.get(id);
    if (existing) return existing;
    const created: Conversation = {
      id,
      messages: [],
      private: false,
      grokBot: false,
      pendingRequestId: null,
      progress: null,
      revision: 0,
    };
    this.items.set(id, created);
    return created;
  }

  append(id: string, message: ChatMessage): Conversation {
    const conversation = this.get(id);
    conversation.messages.push(message);
    if (message.private && message.source !== "grok_bot") conversation.private = true;
    conversation.revision += 1;
    return conversation;
  }

  setGrokBot(id: string, connected: boolean): Conversation {
    const conversation = this.get(id);
    conversation.grokBot = connected;
    conversation.revision += 1;
    return conversation;
  }

  setPending(id: string, requestId: string | null, progress: string | null = null): Conversation {
    const conversation = this.get(id);
    conversation.pendingRequestId = requestId;
    conversation.progress = progress;
    conversation.revision += 1;
    return conversation;
  }
}
