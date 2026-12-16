import { randomBytes } from "node:crypto";
import type {
  CreateWebhookEndpointInput,
  CreateWebhookEndpointResponse,
  ListWebhookDeliveriesQuery,
  ListWebhookDeliveriesResponse,
  ReplayWebhookDeliveryResponse,
  UpdateWebhookEndpointInput,
  WebhookAttemptResponse,
  WebhookDeliveryDetailResponse,
  WebhookDeliveryResponse,
  WebhookEndpointResponse,
} from "@pixforge/shared";
import { and, asc, desc, eq } from "drizzle-orm";
import { env } from "../../config/env.js";
import { db, type Database } from "../../db/index.js";
import {
  chargeEvents,
  webhookAttempts,
  webhookDeliveries,
  webhookEndpoints,
  type WebhookAttempt,
  type WebhookEndpoint,
} from "../../db/schema.js";
import { encryptSecret } from "../../lib/crypto.js";
import { validateWebhookUrl, type DnsLookupFn } from "../../lib/ssrf.js";
import { AppError } from "../../shared/errors.js";
import type { WebhookJobEnqueuer } from "../../workers/webhook.queue.js";

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString("hex")}`;
}

export function serializeEndpoint(row: WebhookEndpoint): WebhookEndpointResponse {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    url: row.url,
    isActive: row.isActive,
    isInternalDemo: row.isInternalDemo,
    simulateMode: row.simulateMode,
    createdAt: row.createdAt.toISOString(),
  };
}

export function serializeAttempt(row: WebhookAttempt): WebhookAttemptResponse {
  return {
    id: row.id,
    deliveryId: row.deliveryId,
    attemptNumber: row.attemptNumber,
    httpStatus: row.httpStatus,
    latencyMs: row.latencyMs,
    requestHeaders: row.requestHeaders,
    responseBody: row.responseBody,
    errorMessage: row.errorMessage,
    isManualReplay: row.isManualReplay,
    startedAt: row.startedAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

export interface WebhooksService {
  listEndpoints(workspaceId: string): Promise<WebhookEndpointResponse[]>;
  createEndpoint(
    workspaceId: string,
    input: CreateWebhookEndpointInput
  ): Promise<CreateWebhookEndpointResponse>;
  updateEndpoint(
    workspaceId: string,
    endpointId: string,
    input: UpdateWebhookEndpointInput
  ): Promise<WebhookEndpointResponse>;
  listDeliveries(
    workspaceId: string,
    query: ListWebhookDeliveriesQuery
  ): Promise<ListWebhookDeliveriesResponse>;
  getDeliveryById(
    workspaceId: string,
    deliveryId: string
  ): Promise<WebhookDeliveryDetailResponse>;
  replayDelivery(
    workspaceId: string,
    deliveryId: string
  ): Promise<ReplayWebhookDeliveryResponse>;
}

export interface CreateWebhooksServiceOptions {
  database?: Database;
  masterKeyHex?: string;
  enqueuer?: WebhookJobEnqueuer;
  dnsLookup?: DnsLookupFn;
  nowProvider?: () => Date;
}

export function createWebhooksService(
  options: CreateWebhooksServiceOptions = {}
): WebhooksService {
  const database = options.database ?? db;
  const masterKeyHex = options.masterKeyHex ?? env.WEBHOOK_SECRET_MASTER_KEY;
  const enqueuer = options.enqueuer;
  const dnsLookup = options.dnsLookup;
  const nowProvider = options.nowProvider ?? (() => new Date());

  return {
    async listEndpoints(workspaceId: string): Promise<WebhookEndpointResponse[]> {
      const rows = await database
        .select()
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.workspaceId, workspaceId))
        .orderBy(desc(webhookEndpoints.createdAt));

      return rows.map(serializeEndpoint);
    },

    async createEndpoint(
      workspaceId: string,
      input: CreateWebhookEndpointInput
    ): Promise<CreateWebhookEndpointResponse> {
      // Strict SSRF validation on endpoint creation (never exempt external creations)
      await validateWebhookUrl(input.url, {
        isInternalDemo: false,
        dnsLookup,
      });

      const rawSecret = generateWebhookSecret();
      const secretEncrypted = encryptSecret(rawSecret, masterKeyHex);

      const [created] = await database
        .insert(webhookEndpoints)
        .values({
          workspaceId,
          url: input.url,
          secretEncrypted,
          isActive: input.isActive,
          isInternalDemo: false,
          simulateMode: input.simulateMode,
          createdAt: nowProvider(),
        })
        .returning();

      if (!created) {
        throw new Error("Failed to create webhook endpoint");
      }

      // Plaintext secret is returned ONLY once upon creation
      return {
        ...serializeEndpoint(created),
        secret: rawSecret,
      };
    },

    async updateEndpoint(
      workspaceId: string,
      endpointId: string,
      input: UpdateWebhookEndpointInput
    ): Promise<WebhookEndpointResponse> {
      const updates: Partial<Pick<WebhookEndpoint, "isActive" | "simulateMode">> = {};
      if (input.isActive !== undefined) {
        updates.isActive = input.isActive;
      }
      if (input.simulateMode !== undefined) {
        updates.simulateMode = input.simulateMode;
      }

      const [updated] = await database
        .update(webhookEndpoints)
        .set(updates)
        .where(
          and(
            eq(webhookEndpoints.id, endpointId),
            eq(webhookEndpoints.workspaceId, workspaceId)
          )
        )
        .returning();

      if (!updated) {
        throw AppError.notFound(
          "WEBHOOK_ENDPOINT_NOT_FOUND",
          `Webhook endpoint ${endpointId} not found`
        );
      }

      return serializeEndpoint(updated);
    },

    async listDeliveries(
      workspaceId: string,
      query: ListWebhookDeliveriesQuery
    ): Promise<ListWebhookDeliveriesResponse> {
      const conditions = [eq(webhookEndpoints.workspaceId, workspaceId)];
      if (query.status) {
        conditions.push(eq(webhookDeliveries.status, query.status));
      }
      if (query.endpointId) {
        conditions.push(eq(webhookDeliveries.endpointId, query.endpointId));
      }

      const rows = await database
        .select({
          id: webhookDeliveries.id,
          eventId: webhookDeliveries.eventId,
          eventType: chargeEvents.type,
          endpointId: webhookDeliveries.endpointId,
          endpointUrl: webhookEndpoints.url,
          status: webhookDeliveries.status,
          attemptsCount: webhookDeliveries.attemptsCount,
          nextRetryAt: webhookDeliveries.nextRetryAt,
          lastAttemptAt: webhookDeliveries.lastAttemptAt,
          createdAt: webhookDeliveries.createdAt,
        })
        .from(webhookDeliveries)
        .innerJoin(webhookEndpoints, eq(webhookDeliveries.endpointId, webhookEndpoints.id))
        .innerJoin(chargeEvents, eq(webhookDeliveries.eventId, chargeEvents.id))
        .where(and(...conditions))
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(query.limit)
        .offset(query.offset);

      const data: WebhookDeliveryResponse[] = rows.map((row) => ({
        id: row.id,
        eventId: row.eventId,
        eventType: row.eventType,
        endpointId: row.endpointId,
        endpointUrl: row.endpointUrl,
        status: row.status,
        attemptsCount: row.attemptsCount,
        nextRetryAt: row.nextRetryAt ? row.nextRetryAt.toISOString() : null,
        lastAttemptAt: row.lastAttemptAt ? row.lastAttemptAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
      }));

      return {
        data,
        pagination: {
          limit: query.limit,
          offset: query.offset,
          count: data.length,
        },
      };
    },

    async getDeliveryById(
      workspaceId: string,
      deliveryId: string
    ): Promise<WebhookDeliveryDetailResponse> {
      const rows = await database
        .select({
          id: webhookDeliveries.id,
          eventId: webhookDeliveries.eventId,
          eventType: chargeEvents.type,
          eventPayload: chargeEvents.payload,
          endpointId: webhookDeliveries.endpointId,
          endpointUrl: webhookEndpoints.url,
          status: webhookDeliveries.status,
          attemptsCount: webhookDeliveries.attemptsCount,
          nextRetryAt: webhookDeliveries.nextRetryAt,
          lastAttemptAt: webhookDeliveries.lastAttemptAt,
          createdAt: webhookDeliveries.createdAt,
        })
        .from(webhookDeliveries)
        .innerJoin(webhookEndpoints, eq(webhookDeliveries.endpointId, webhookEndpoints.id))
        .innerJoin(chargeEvents, eq(webhookDeliveries.eventId, chargeEvents.id))
        .where(
          and(
            eq(webhookDeliveries.id, deliveryId),
            eq(webhookEndpoints.workspaceId, workspaceId)
          )
        )
        .limit(1);

      const delivery = rows[0];
      if (!delivery) {
        throw AppError.notFound(
          "WEBHOOK_DELIVERY_NOT_FOUND",
          `Webhook delivery ${deliveryId} not found`
        );
      }

      const attempts = await database
        .select()
        .from(webhookAttempts)
        .where(eq(webhookAttempts.deliveryId, delivery.id))
        .orderBy(asc(webhookAttempts.attemptNumber));

      return {
        id: delivery.id,
        eventId: delivery.eventId,
        eventType: delivery.eventType,
        endpointId: delivery.endpointId,
        endpointUrl: delivery.endpointUrl,
        status: delivery.status,
        attemptsCount: delivery.attemptsCount,
        nextRetryAt: delivery.nextRetryAt ? delivery.nextRetryAt.toISOString() : null,
        lastAttemptAt: delivery.lastAttemptAt ? delivery.lastAttemptAt.toISOString() : null,
        createdAt: delivery.createdAt.toISOString(),
        payload: delivery.eventPayload,
        attempts: attempts.map(serializeAttempt),
      };
    },

    async replayDelivery(
      workspaceId: string,
      deliveryId: string
    ): Promise<ReplayWebhookDeliveryResponse> {
      if (!enqueuer) {
        throw AppError.serviceUnavailable(
          "WEBHOOK_QUEUE_UNAVAILABLE",
          "Webhook delivery queue is not configured"
        );
      }

      const rows = await database
        .select({
          id: webhookDeliveries.id,
        })
        .from(webhookDeliveries)
        .innerJoin(webhookEndpoints, eq(webhookDeliveries.endpointId, webhookEndpoints.id))
        .where(
          and(
            eq(webhookDeliveries.id, deliveryId),
            eq(webhookEndpoints.workspaceId, workspaceId)
          )
        )
        .limit(1);

      if (!rows[0]) {
        throw AppError.notFound(
          "WEBHOOK_DELIVERY_NOT_FOUND",
          `Webhook delivery ${deliveryId} not found`
        );
      }

      const replayJobId = `replay-${deliveryId}-${nowProvider().getTime()}`;
      try {
        const jobId = await enqueuer.enqueueDelivery(
          { deliveryId, isManualReplay: true },
          { jobId: replayJobId, attempts: 1 }
        );

        return {
          deliveryId,
          queued: true,
          jobId,
        };
      } catch {
        throw AppError.serviceUnavailable(
          "WEBHOOK_QUEUE_UNAVAILABLE",
          "Unable to enqueue manual webhook replay"
        );
      }
    },
  };
}
