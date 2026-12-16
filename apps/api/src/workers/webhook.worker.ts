import { randomUUID } from "node:crypto";
import { Worker, type Job } from "bullmq";
import { eq, sql } from "drizzle-orm";
import { env } from "../config/env.js";
import { db, type Database } from "../db/index.js";
import {
  chargeEvents,
  webhookAttempts,
  webhookDeliveries,
  webhookEndpoints,
  type WebhookDeliveryStatus,
  type WebhookSimulateMode,
} from "../db/schema.js";
import { decryptSecret } from "../lib/crypto.js";
import {
  DEFAULT_WEBHOOK_TIMEOUT_MS,
  safeWebhookFetch,
  type DnsLookupFn,
  type SafeWebhookFetchResult,
} from "../lib/ssrf.js";
import {
  buildWebhookSignatureHeaders,
  sanitizeHeadersForAudit,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
} from "../lib/webhookSignature.js";
import type { RealtimeEventBus } from "../realtime/eventBus.js";
import {
  buildBullMqConnectionOptions,
  WEBHOOK_BACKOFF_DELAY_MS,
  WEBHOOK_DELIVERIES_QUEUE_NAME,
  WEBHOOK_MAX_ATTEMPTS,
  type WebhookDeliveryJobData,
} from "./webhook.queue.js";

export function computeWebhookBackoffMs(
  attemptNumber: number,
  baseDelayMs: number = WEBHOOK_BACKOFF_DELAY_MS
): number {
  const exponent = Math.max(0, attemptNumber - 1);
  return baseDelayMs * Math.pow(2, exponent);
}

/**
 * Local deterministic simulator for internal demo webhook endpoints (is_internal_demo = true).
 * Never performs external network calls.
 */
export function simulateDemoWebhookResponse(
  simulateMode: WebhookSimulateMode,
  attemptNumber: number,
  timeoutMs: number = DEFAULT_WEBHOOK_TIMEOUT_MS
): SafeWebhookFetchResult {
  switch (simulateMode) {
    case "NONE":
      return {
        ok: true,
        httpStatus: 200,
        responseBody: JSON.stringify({
          received: true,
          simulated: true,
          mode: "NONE",
        }),
        errorMessage: null,
        latencyMs: 12,
      };

    case "HTTP_500":
      return {
        ok: false,
        httpStatus: 500,
        responseBody: JSON.stringify({
          error: "Simulated internal server error",
          mode: "HTTP_500",
        }),
        errorMessage: "Simulated HTTP 500 Internal Server Error",
        latencyMs: 18,
      };

    case "TIMEOUT":
      return {
        ok: false,
        httpStatus: null,
        responseBody: null,
        errorMessage: `Simulated webhook timeout after ${timeoutMs}ms`,
        latencyMs: timeoutMs,
      };

    case "FLAKY":
      if (attemptNumber <= 2) {
        return {
          ok: false,
          httpStatus: 503,
          responseBody: JSON.stringify({
            error: "Simulated transient flaky failure",
            attemptNumber,
            mode: "FLAKY",
          }),
          errorMessage: `Simulated FLAKY failure on attempt ${attemptNumber} (recovers on attempt 3)`,
          latencyMs: 25,
        };
      }
      return {
        ok: true,
        httpStatus: 200,
        responseBody: JSON.stringify({
          received: true,
          simulated: true,
          mode: "FLAKY",
          recoveredOnAttempt: attemptNumber,
        }),
        errorMessage: null,
        latencyMs: 15,
      };
  }
}

export interface ExecuteWebhookAttemptOptions {
  database?: Database;
  masterKeyHex?: string;
  timeoutMs?: number;
  nowProvider?: () => Date;
  dnsLookup?: DnsLookupFn;
  fetchImpl?: typeof fetch;
  eventBus?: RealtimeEventBus;
}

export interface BullAttemptMeta {
  bullAttemptNumber: number;
  maxAttempts: number;
}

export interface ExecuteWebhookAttemptOutcome {
  deliveryId: string;
  attemptNumber: number;
  ok: boolean;
  deliveryStatus: WebhookDeliveryStatus;
  httpStatus: number | null;
  errorMessage: string | null;
}

export async function executeWebhookDeliveryAttempt(
  jobData: WebhookDeliveryJobData,
  bullMeta: BullAttemptMeta,
  options: ExecuteWebhookAttemptOptions = {}
): Promise<ExecuteWebhookAttemptOutcome> {
  const database = options.database ?? db;
  const masterKeyHex = options.masterKeyHex ?? env.WEBHOOK_SECRET_MASTER_KEY;
  const timeoutMs = options.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS;
  const nowProvider = options.nowProvider ?? (() => new Date());
  const isManualReplay = Boolean(jobData.isManualReplay);

  const rows = await database
    .select({
      deliveryId: webhookDeliveries.id,
      deliveryStatus: webhookDeliveries.status,
      attemptsCount: webhookDeliveries.attemptsCount,
      workspaceId: webhookEndpoints.workspaceId,
      endpointId: webhookEndpoints.id,
      endpointUrl: webhookEndpoints.url,
      secretEncrypted: webhookEndpoints.secretEncrypted,
      isActive: webhookEndpoints.isActive,
      isInternalDemo: webhookEndpoints.isInternalDemo,
      simulateMode: webhookEndpoints.simulateMode,
      eventId: chargeEvents.id,
      eventType: chargeEvents.type,
      eventPayload: chargeEvents.payload,
      eventCreatedAt: chargeEvents.createdAt,
    })
    .from(webhookDeliveries)
    .innerJoin(webhookEndpoints, eq(webhookDeliveries.endpointId, webhookEndpoints.id))
    .innerJoin(chargeEvents, eq(webhookDeliveries.eventId, chargeEvents.id))
    .where(eq(webhookDeliveries.id, jobData.deliveryId))
    .limit(1);

  const record = rows[0];
  if (!record) {
    throw new Error(`Webhook delivery ${jobData.deliveryId} not found`);
  }

  // Compute monotonic attempt number safe against replays
  const maxAttemptRows = await database
    .select({
      maxAttempt: sql<number>`COALESCE(MAX(${webhookAttempts.attemptNumber}), 0)::int`,
    })
    .from(webhookAttempts)
    .where(eq(webhookAttempts.deliveryId, record.deliveryId));

  const attemptNumber = (maxAttemptRows[0]?.maxAttempt ?? record.attemptsCount) + 1;

  const secret = decryptSecret(record.secretEncrypted, masterKeyHex);
  const startedAt = nowProvider();
  const timestampSeconds = Math.floor(startedAt.getTime() / 1000);

  const wirePayload = JSON.stringify({
    id: record.eventId,
    type: record.eventType,
    deliveryId: record.deliveryId,
    createdAt: record.eventCreatedAt.toISOString(),
    data: record.eventPayload,
  });

  const { timestamp, signature } = buildWebhookSignatureHeaders(
    wirePayload,
    secret,
    timestampSeconds
  );

  const requestHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "PixForge-Webhook/1.0",
    "X-PixForge-Event": record.eventType,
    "X-PixForge-Delivery-Id": record.deliveryId,
    [WEBHOOK_TIMESTAMP_HEADER]: timestamp,
    [WEBHOOK_SIGNATURE_HEADER]: signature,
  };

  let fetchResult: SafeWebhookFetchResult;
  if (record.isInternalDemo) {
    fetchResult = simulateDemoWebhookResponse(
      record.simulateMode,
      attemptNumber,
      timeoutMs
    );
  } else {
    fetchResult = await safeWebhookFetch({
      url: record.endpointUrl,
      body: wirePayload,
      headers: requestHeaders,
      isInternalDemo: false,
      timeoutMs,
      dnsLookup: options.dnsLookup,
      fetchImpl: options.fetchImpl,
    });
  }

  const completedAt = nowProvider();
  const isFinalAutomaticAttempt =
    !isManualReplay && bullMeta.bullAttemptNumber >= bullMeta.maxAttempts;

  let nextDeliveryStatus: WebhookDeliveryStatus;
  let nextRetryAt: Date | null = null;

  if (fetchResult.ok) {
    nextDeliveryStatus = "DELIVERED";
  } else if (isManualReplay) {
    nextDeliveryStatus =
      record.deliveryStatus === "DEAD_LETTER" ? "DEAD_LETTER" : "FAILED";
  } else if (isFinalAutomaticAttempt) {
    nextDeliveryStatus = "DEAD_LETTER";
  } else {
    nextDeliveryStatus = "FAILED";
    const delayMs = computeWebhookBackoffMs(bullMeta.bullAttemptNumber);
    nextRetryAt = new Date(completedAt.getTime() + delayMs);
  }

  await database.transaction(async (tx) => {
    await tx.insert(webhookAttempts).values({
      deliveryId: record.deliveryId,
      attemptNumber,
      httpStatus: fetchResult.httpStatus,
      latencyMs: fetchResult.latencyMs,
      requestHeaders: sanitizeHeadersForAudit(requestHeaders),
      responseBody: fetchResult.responseBody,
      errorMessage: fetchResult.errorMessage,
      isManualReplay,
      startedAt,
      completedAt,
    });

    await tx
      .update(webhookDeliveries)
      .set({
        status: nextDeliveryStatus,
        attemptsCount: attemptNumber,
        lastAttemptAt: completedAt,
        nextRetryAt,
      })
      .where(eq(webhookDeliveries.id, record.deliveryId));
  });

  if (options.eventBus) {
    const timestampIso = completedAt.toISOString();
    const statusEventType =
      nextDeliveryStatus === "DELIVERED"
        ? "webhook.delivered"
        : nextDeliveryStatus === "DEAD_LETTER"
          ? "webhook.dead_letter"
          : "webhook.failed";

    await Promise.allSettled([
      options.eventBus.publish({
        id: randomUUID(),
        type: "webhook.attempt",
        workspaceId: record.workspaceId,
        timestamp: timestampIso,
        data: {
          deliveryId: record.deliveryId,
          endpointId: record.endpointId,
          eventId: record.eventId,
          eventType: record.eventType,
          attemptNumber,
          httpStatus: fetchResult.httpStatus,
          latencyMs: fetchResult.latencyMs,
          errorMessage: fetchResult.errorMessage,
          isManualReplay,
        },
      }),
      options.eventBus.publish({
        id: randomUUID(),
        type: statusEventType,
        workspaceId: record.workspaceId,
        timestamp: timestampIso,
        data: {
          deliveryId: record.deliveryId,
          endpointId: record.endpointId,
          eventId: record.eventId,
          eventType: record.eventType,
          status: nextDeliveryStatus,
          attemptsCount: attemptNumber,
          nextRetryAt: nextRetryAt ? nextRetryAt.toISOString() : null,
        },
      }),
    ]);
  }

  if (!fetchResult.ok && !isManualReplay) {
    throw new Error(
      fetchResult.errorMessage ??
        `Webhook delivery failed with HTTP status ${fetchResult.httpStatus ?? "N/A"}`
    );
  }

  return {
    deliveryId: record.deliveryId,
    attemptNumber,
    ok: fetchResult.ok,
    deliveryStatus: nextDeliveryStatus,
    httpStatus: fetchResult.httpStatus,
    errorMessage: fetchResult.errorMessage,
  };
}

export interface CreateWebhookWorkerOptions extends ExecuteWebhookAttemptOptions {
  redisUrl?: string;
  concurrency?: number;
}

export function createWebhookWorker(
  options: CreateWebhookWorkerOptions = {}
): Worker<WebhookDeliveryJobData> {
  const worker = new Worker<WebhookDeliveryJobData>(
    WEBHOOK_DELIVERIES_QUEUE_NAME,
    async (job: Job<WebhookDeliveryJobData>) => {
      const bullAttemptNumber = job.attemptsMade + 1;
      const maxAttempts = job.opts.attempts ?? WEBHOOK_MAX_ATTEMPTS;

      return executeWebhookDeliveryAttempt(
        job.data,
        { bullAttemptNumber, maxAttempts },
        options
      );
    },
    {
      connection: buildBullMqConnectionOptions(options.redisUrl),
      concurrency: options.concurrency ?? 10,
    }
  );

  return worker;
}
