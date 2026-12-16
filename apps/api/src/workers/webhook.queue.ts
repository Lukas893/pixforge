import { Queue, type ConnectionOptions, type JobsOptions } from "bullmq";
import { env } from "../config/env.js";

export const WEBHOOK_DELIVERIES_QUEUE_NAME = "webhook-deliveries";
export const WEBHOOK_MAX_ATTEMPTS = 5;
export const WEBHOOK_BACKOFF_DELAY_MS = 5_000;

export interface WebhookDeliveryJobData {
  deliveryId: string;
  isManualReplay?: boolean;
}

export interface EnqueueWebhookDeliveryOptions {
  jobId?: string;
  attempts?: number;
}

export interface WebhookJobEnqueuer {
  enqueueDelivery(
    data: WebhookDeliveryJobData,
    options?: EnqueueWebhookDeliveryOptions
  ): Promise<string>;
  close(): Promise<void>;
}

export function buildBullMqConnectionOptions(
  redisUrl: string = env.REDIS_URL
): ConnectionOptions {
  const parsed = new URL(redisUrl);
  const dbPath = parsed.pathname.replace(/^\//, "");
  const db = dbPath ? Number(dbPath) : 0;

  return {
    host: parsed.hostname || "127.0.0.1",
    port: parsed.port ? Number(parsed.port) : 6379,
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    db: Number.isNaN(db) ? 0 : db,
    tls: parsed.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}

export function createWebhookQueue(
  redisUrl: string = env.REDIS_URL
): Queue<WebhookDeliveryJobData> {
  return new Queue<WebhookDeliveryJobData>(WEBHOOK_DELIVERIES_QUEUE_NAME, {
    connection: buildBullMqConnectionOptions(redisUrl),
    defaultJobOptions: {
      attempts: WEBHOOK_MAX_ATTEMPTS,
      backoff: {
        type: "exponential",
        delay: WEBHOOK_BACKOFF_DELAY_MS,
      },
      removeOnComplete: 1_000,
      removeOnFail: 5_000,
    },
  });
}

export function createBullMqWebhookEnqueuer(
  queue: Queue<WebhookDeliveryJobData> = createWebhookQueue()
): WebhookJobEnqueuer {
  return {
    async enqueueDelivery(
      data: WebhookDeliveryJobData,
      options?: EnqueueWebhookDeliveryOptions
    ): Promise<string> {
      const jobId = options?.jobId ?? `delivery-${data.deliveryId}`;
      const jobOpts: JobsOptions = {
        jobId,
        attempts:
          options?.attempts ?? (data.isManualReplay ? 1 : WEBHOOK_MAX_ATTEMPTS),
        backoff: data.isManualReplay
          ? undefined
          : {
              type: "exponential",
              delay: WEBHOOK_BACKOFF_DELAY_MS,
            },
      };

      const job = await queue.add("deliver-webhook", data, jobOpts);
      return job.id ?? jobId;
    },

    async close(): Promise<void> {
      await queue.close();
    },
  };
}
