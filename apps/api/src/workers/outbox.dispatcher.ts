import { hostname } from "node:os";
import { and, asc, eq, inArray, isNull, lte, lt, or } from "drizzle-orm";
import { db, type Database } from "../db/index.js";
import {
  chargeEvents,
  charges,
  outboxEvents,
  webhookDeliveries,
  webhookEndpoints,
  type OutboxEvent,
} from "../db/schema.js";
import type { WebhookJobEnqueuer } from "./webhook.queue.js";

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_STALE_LOCK_MS = 60_000;
const BASE_RETRY_BACKOFF_MS = 5_000;
const MAX_RETRY_BACKOFF_MS = 300_000;

export function computeOutboxBackoffMs(retryCount: number): number {
  const exponent = Math.max(0, Math.min(retryCount, 10));
  return Math.min(BASE_RETRY_BACKOFF_MS * Math.pow(2, exponent), MAX_RETRY_BACKOFF_MS);
}

export interface OutboxDispatcherLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

const noopLogger: OutboxDispatcherLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

export interface OutboxDispatcherOptions {
  database?: Database;
  enqueuer: WebhookJobEnqueuer;
  pollIntervalMs?: number;
  batchSize?: number;
  staleLockMs?: number;
  workerId?: string;
  nowProvider?: () => Date;
  logger?: OutboxDispatcherLogger;
}

export interface OutboxDispatcher {
  processBatch(): Promise<number>;
  start(): void;
  stop(): Promise<void>;
}

export function createOutboxDispatcher(options: OutboxDispatcherOptions): OutboxDispatcher {
  const database = options.database ?? db;
  const enqueuer = options.enqueuer;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const staleLockMs = options.staleLockMs ?? DEFAULT_STALE_LOCK_MS;
  const workerId = options.workerId ?? `outbox-${hostname()}-${process.pid}`;
  const nowProvider = options.nowProvider ?? (() => new Date());
  const logger = options.logger ?? noopLogger;

  let running = false;
  let timer: NodeJS.Timeout | null = null;
  let activeRun: Promise<void> | null = null;

  async function claimPendingBatch(now: Date): Promise<OutboxEvent[]> {
    const staleBefore = new Date(now.getTime() - staleLockMs);

    return database.transaction(async (tx) => {
      const dueEvents = await tx
        .select()
        .from(outboxEvents)
        .where(
          and(
            inArray(outboxEvents.status, ["PENDING", "FAILED"]),
            lte(outboxEvents.nextRetryAt, now),
            or(isNull(outboxEvents.lockedAt), lt(outboxEvents.lockedAt, staleBefore))
          )
        )
        .orderBy(asc(outboxEvents.createdAt))
        .limit(batchSize)
        .for("update", { skipLocked: true });

      if (dueEvents.length === 0) {
        return [];
      }

      const ids = dueEvents.map((e) => e.id);
      return tx
        .update(outboxEvents)
        .set({
          lockedAt: now,
          lockedBy: workerId,
        })
        .where(inArray(outboxEvents.id, ids))
        .returning();
    });
  }

  async function resolveWorkspaceId(outboxEvent: OutboxEvent): Promise<string | null> {
    const payloadWorkspaceId = outboxEvent.payload?.workspaceId;
    if (typeof payloadWorkspaceId === "string" && payloadWorkspaceId.length > 0) {
      return payloadWorkspaceId;
    }

    const rows = await database
      .select({ workspaceId: charges.workspaceId })
      .from(chargeEvents)
      .innerJoin(charges, eq(chargeEvents.chargeId, charges.id))
      .where(eq(chargeEvents.id, outboxEvent.eventId))
      .limit(1);

    return rows[0]?.workspaceId ?? null;
  }

  async function dispatchSingleEvent(outboxEvent: OutboxEvent): Promise<void> {
    const now = nowProvider();
    try {
      const workspaceId = await resolveWorkspaceId(outboxEvent);
      if (!workspaceId) {
        throw new Error(`Could not resolve workspaceId for outbox event ${outboxEvent.id}`);
      }

      const activeEndpoints = await database
        .select({ id: webhookEndpoints.id })
        .from(webhookEndpoints)
        .where(
          and(
            eq(webhookEndpoints.workspaceId, workspaceId),
            eq(webhookEndpoints.isActive, true)
          )
        );

      for (const endpoint of activeEndpoints) {
        const inserted = await database
          .insert(webhookDeliveries)
          .values({
            eventId: outboxEvent.eventId,
            endpointId: endpoint.id,
            status: "PENDING",
            attemptsCount: 0,
            createdAt: now,
          })
          .onConflictDoNothing({
            target: [webhookDeliveries.eventId, webhookDeliveries.endpointId],
          })
          .returning({ id: webhookDeliveries.id });

        let deliveryId = inserted[0]?.id;
        if (!deliveryId) {
          const existing = await database
            .select({ id: webhookDeliveries.id })
            .from(webhookDeliveries)
            .where(
              and(
                eq(webhookDeliveries.eventId, outboxEvent.eventId),
                eq(webhookDeliveries.endpointId, endpoint.id)
              )
            )
            .limit(1);
          deliveryId = existing[0]?.id;
        }

        if (deliveryId) {
          await enqueuer.enqueueDelivery(
            { deliveryId, isManualReplay: false },
            { jobId: `delivery-${deliveryId}` }
          );
        }
      }

      await database
        .update(outboxEvents)
        .set({
          status: "PUBLISHED",
          publishedAt: nowProvider(),
          lockedAt: null,
          lockedBy: null,
          lastError: null,
        })
        .where(eq(outboxEvents.id, outboxEvent.id));
    } catch (err) {
      const nextRetryCount = outboxEvent.retryCount + 1;
      const backoffMs = computeOutboxBackoffMs(nextRetryCount);
      const nextRetryAt = new Date(nowProvider().getTime() + backoffMs);
      const message = err instanceof Error ? err.message : String(err);

      logger.warn(
        { outboxEventId: outboxEvent.id, retryCount: nextRetryCount, err: message },
        "Failed to dispatch outbox event; scheduled retry with backoff"
      );

      await database
        .update(outboxEvents)
        .set({
          status: "FAILED",
          retryCount: nextRetryCount,
          nextRetryAt,
          lastError: message.slice(0, 1_000),
          lockedAt: null,
          lockedBy: null,
        })
        .where(eq(outboxEvents.id, outboxEvent.id));
    }
  }

  async function processBatch(): Promise<number> {
    const claimed = await claimPendingBatch(nowProvider());
    for (const event of claimed) {
      await dispatchSingleEvent(event);
    }
    return claimed.length;
  }

  function scheduleNext(): void {
    if (!running) return;
    timer = setTimeout(() => {
      activeRun = processBatch()
        .then(() => undefined)
        .catch((err) => {
          logger.error({ err }, "Outbox dispatcher polling cycle failed");
        })
        .finally(() => {
          activeRun = null;
          scheduleNext();
        });
    }, pollIntervalMs);
  }

  return {
    processBatch,
    start() {
      if (running) return;
      running = true;
      logger.info({ workerId, pollIntervalMs, batchSize }, "Outbox dispatcher started");
      scheduleNext();
    },
    async stop() {
      running = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (activeRun) {
        await activeRun;
      }
      logger.info({ workerId }, "Outbox dispatcher stopped");
    },
  };
}
