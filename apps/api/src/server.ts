import { buildApp } from "./app.js";
import { env } from "./config/env.js";
import { closeDb } from "./db/index.js";
import { closeRedis } from "./lib/redis.js";
import { createRealtimeEventBus } from "./realtime/eventBus.js";
import { createOutboxDispatcher } from "./workers/outbox.dispatcher.js";
import { createBullMqWebhookEnqueuer } from "./workers/webhook.queue.js";
import { createWebhookWorker } from "./workers/webhook.worker.js";

async function start(): Promise<void> {
  const loggerConfig =
    env.NODE_ENV === "development"
      ? {
          level: "debug",
          transport: {
            target: "pino-pretty",
            options: {
              translateTime: "HH:MM:ss Z",
              ignore: "pid,hostname",
            },
          },
        }
      : {
          level: env.NODE_ENV === "test" ? "silent" : "info",
        };

  const webhookEnqueuer = createBullMqWebhookEnqueuer();
  const eventBus = createRealtimeEventBus({
    mode: "redis",
    redisUrl: env.REDIS_URL,
  });

  const app = await buildApp({
    webOrigin: env.WEB_ORIGIN,
    logger: loggerConfig,
    webhookEnqueuer,
    eventBus,
  });

  const outboxDispatcher = createOutboxDispatcher({
    enqueuer: webhookEnqueuer,
    logger: app.log,
  });

  const webhookWorker = createWebhookWorker({
    eventBus,
  });
  webhookWorker.on("failed", (job, err) => {
    app.log.warn(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, err: err.message },
      "Webhook delivery job attempt failed"
    );
  });
  webhookWorker.on("error", (err) => {
    app.log.error({ err }, "Webhook worker error");
  });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "Shutting down PixForge API, SSE, and workers gracefully...");
    try {
      await outboxDispatcher.stop();
      await Promise.allSettled([
        webhookWorker.close(),
        webhookEnqueuer.close(),
        eventBus.close(),
        app.close(),
      ]);
      await Promise.allSettled([closeDb(), closeRedis()]);
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, "Error during graceful shutdown");
      process.exit(1);
    }
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  try {
    await app.listen({ host: env.HOST, port: env.PORT });
    outboxDispatcher.start();
    app.log.info(
      { host: env.HOST, port: env.PORT },
      "PixForge API, SSE realtime stream, and webhook engine are running"
    );
  } catch (err) {
    app.log.error({ err }, "Failed to start PixForge API");
    await outboxDispatcher.stop();
    await Promise.allSettled([
      webhookWorker.close(),
      webhookEnqueuer.close(),
      eventBus.close(),
      closeDb(),
      closeRedis(),
    ]);
    process.exit(1);
  }
}

void start();
