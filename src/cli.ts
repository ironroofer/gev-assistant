#!/usr/bin/env node
import { resolve } from "node:path";
import { createRuntime } from "./app.ts";
import { loadConfig } from "./config.ts";
import { startServer } from "./server.ts";

function argValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  return args[index + 1];
}

function configPath(args: string[]): string {
  return resolve(argValue(args, "--config") || process.env.GEV_ASSISTANT_CONFIG || "config.json");
}

async function serve(args: string[]): Promise<void> {
  const config = loadConfig(configPath(args));
  const runtime = await createRuntime(config);
  const token = process.env.GEV_ASSISTANT_ACCESS_TOKEN;
  const server = await startServer(runtime, token);
  runtime.logger.info("listening", { bind: config.bind, port: server.port });
  const shutdown = async () => {
    await server.close();
    await runtime.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function chatgpt(args: string[]): Promise<void> {
  const config = loadConfig(configPath(args));
  const runtime = await createRuntime(config);
  const command = args[1];
  try {
    if (command === "sign-in") {
      const creds = await runtime.oauth.signIn({ openBrowser: true });
      const plan = creds.scopes.includes("chatgpt.tokens.use.direct");
      process.stdout.write(
        `Signed in. Plan usage: ${plan ? "granted" : "not granted"}. Enable models.chatgpt.enabled after sign-in.\n`,
      );
      if (plan) {
        try {
          const adapter = runtime.adapters.chatgpt as {
            listModels: () => Promise<Array<{ slug: string; display_name: string }>>;
          };
          const models = await adapter.listModels();
          const preferred = config.models.chatgpt.preferred_model;
          const offered = models.some((item) => item.slug === preferred);
          process.stdout.write(
            offered
              ? `Preferred model ${preferred} is available.\n`
              : `Preferred model ${preferred} is not offered. Choices: ${models
                  .map((item) => item.slug)
                  .join(", ")}\n`,
          );
        } catch (error) {
          process.stdout.write(
            `Signed in, but the model list could not be read: ${
              error instanceof Error ? error.message : "error"
            }\n`,
          );
        }
      }
      return;
    }
    if (command === "status") {
      process.stdout.write(`${JSON.stringify(runtime.oauth.status(), null, 2)}\n`);
      return;
    }
    if (command === "sign-out") {
      const result = await runtime.oauth.signOut();
      process.stdout.write(`${result.message}\n`);
      return;
    }
    throw new Error("usage: chatgpt sign-in|status|sign-out");
  } finally {
    await runtime.close();
  }
}

async function smoke(args: string[]): Promise<void> {
  const { runSmoke } = await import("./smoke.ts");
  await runSmoke(configPath(args));
}

async function grokBotSmoke(args: string[]): Promise<void> {
  const { runGrokBotSmoke } = await import("./grok-bot/smoke.ts");
  await runGrokBotSmoke(configPath(args));
}

const args = process.argv.slice(2);
const command = args[0] || "serve";
const run =
  command === "serve"
    ? serve(args)
    : command === "chatgpt"
      ? chatgpt(args)
      : command === "smoke"
        ? smoke(args)
        : command === "grok-bot-smoke"
          ? grokBotSmoke(args)
          : Promise.reject(
              new Error("usage: serve | smoke | grok-bot-smoke | chatgpt sign-in|status|sign-out"),
            );

run.catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
  process.exit(1);
});
