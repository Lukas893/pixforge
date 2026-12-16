import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { sha256Hex } from "../src/lib/crypto.js";
import {
  buildWebhookSignatureHeaders,
  sanitizeHeadersForAudit,
  verifyWebhookSignatureHeader,
} from "../src/lib/webhookSignature.js";
import type { ApiKeyAuthStore } from "../src/middlewares/apiKeyAuth.js";
import type { RateLimitRedisClient } from "../src/middlewares/rateLimit.js";
import type { WebhooksService } from "../src/modules/webhooks/webhooks.service.js";
import { computeOutboxBackoffMs } from "../src/workers/outbox.dispatcher.js";
import {
  computeWebhookBackoffMs,
  simulateDemoWebhookResponse,
} from "../src/workers/webhook.worker.js";

const VALID_API_KEY = "sk_test_pixforge_webhook_test_key_01";
const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const API_KEY_ID = "00000000-0000-4000-8000-000000000002";

describe("Webhook Signature & Header Audit", () => {
  it("generates and verifies X-PixForge-Signature (t=<ts>,v1=<hmac>) and X-PixForge-Timestamp", () => {
    const rawBody = JSON.stringify({ id: "evt_1", type: "charge.paid", amountCents: 4990 });
    const secret = "whsec_test_signing_secret_123456";
    const ts = 1_797_450_000;

    const { timestamp, signature } = buildWebhookSignatureHeaders(rawBody, secret, ts);

    expect(timestamp).toBe(String(ts));
    expect(signature).toMatch(/^t=1797450000,v1=[0-9a-f]{64}$/);

    // Valid verification within tolerance window
    expect(
      verifyWebhookSignatureHeader(rawBody, secret, signature, {
        nowSeconds: ts + 30,
        toleranceSeconds: 300,
      })
    ).toBe(true);

    // Tampered payload fails
    expect(
      verifyWebhookSignatureHeader(`${rawBody} `, secret, signature, {
        nowSeconds: ts + 30,
      })
    ).toBe(false);

    // Wrong secret fails
    expect(
      verifyWebhookSignatureHeader(rawBody, "whsec_wrong", signature, {
        nowSeconds: ts + 30,
      })
    ).toBe(false);

    // Expired timestamp outside tolerance fails
    expect(
      verifyWebhookSignatureHeader(rawBody, secret, signature, {
        nowSeconds: ts + 600,
        toleranceSeconds: 300,
      })
    ).toBe(false);
  });

  it("strips sensitive headers while keeping PixForge signature headers for audit logs", () => {
    const sanitized = sanitizeHeadersForAudit({
      "Content-Type": "application/json",
      "X-PixForge-Timestamp": "1797450000",
      "X-PixForge-Signature": "t=1797450000,v1=abc",
      Authorization: "Bearer secret-should-not-be-logged",
      Cookie: "session=secret",
    });

    expect(sanitized).toEqual({
      "Content-Type": "application/json",
      "X-PixForge-Timestamp": "1797450000",
      "X-PixForge-Signature": "t=1797450000,v1=abc",
    });
  });
});

describe("Webhook Demo Simulator (simulate_mode) & Backoff", () => {
  it("handles NONE mode with 200 OK", () => {
    const res = simulateDemoWebhookResponse("NONE", 1);
    expect(res.ok).toBe(true);
    expect(res.httpStatus).toBe(200);
    expect(res.errorMessage).toBeNull();
  });

  it("handles HTTP_500 mode with 500 failure", () => {
    const res = simulateDemoWebhookResponse("HTTP_500", 1);
    expect(res.ok).toBe(false);
    expect(res.httpStatus).toBe(500);
    expect(res.errorMessage).toContain("500");
  });

  it("handles TIMEOUT mode with null httpStatus and timeout error", () => {
    const res = simulateDemoWebhookResponse("TIMEOUT", 1, 5_000);
    expect(res.ok).toBe(false);
    expect(res.httpStatus).toBeNull();
    expect(res.latencyMs).toBe(5_000);
    expect(res.errorMessage).toContain("timeout");
  });

  it("handles FLAKY mode by failing attempts 1 & 2 and succeeding on attempt 3", () => {
    const attempt1 = simulateDemoWebhookResponse("FLAKY", 1);
    const attempt2 = simulateDemoWebhookResponse("FLAKY", 2);
    const attempt3 = simulateDemoWebhookResponse("FLAKY", 3);

    expect(attempt1.ok).toBe(false);
    expect(attempt1.httpStatus).toBe(503);
    expect(attempt2.ok).toBe(false);
    expect(attempt2.httpStatus).toBe(503);
    expect(attempt3.ok).toBe(true);
    expect(attempt3.httpStatus).toBe(200);
  });

  it("computes exponential backoff delays starting at 5000ms", () => {
    expect(computeWebhookBackoffMs(1)).toBe(5_000);
    expect(computeWebhookBackoffMs(2)).toBe(10_000);
    expect(computeWebhookBackoffMs(3)).toBe(20_000);
    expect(computeWebhookBackoffMs(4)).toBe(40_000);
    expect(computeOutboxBackoffMs(1)).toBe(10_000);
    expect(computeOutboxBackoffMs(20)).toBe(300_000);
  });
});

describe("Webhooks Management & Replay HTTP Routes", () => {
  function createAuthDeps(): {
    apiKeyStore: ApiKeyAuthStore;
    redisClient: RateLimitRedisClient;
  } {
    const validHash = sha256Hex(VALID_API_KEY);
    return {
      apiKeyStore: {
        async findActiveByHash(hash) {
          if (hash !== validHash) return null;
          return {
            id: API_KEY_ID,
            workspaceId: WORKSPACE_ID,
            name: "Webhook Test Key",
            keyPrefix: "sk_test_pixforge",
            rateLimitRpm: 100,
            workspaceExpiresAt: null,
          };
        },
        async touchLastUsed() {},
      },
      redisClient: {
        async eval(_script, _n, _k, windowMs) {
          return [1, Number(windowMs)];
        },
      },
    };
  }

  it("exposes endpoints CRUD, delivery inspection with attempts, and manual replay", async () => {
    const endpointId = randomUUID();
    const deliveryId = randomUUID();
    const eventId = randomUUID();
    const nowIso = "2026-12-16T21:30:00.000Z";

    const webhooksService: WebhooksService = {
      listEndpoints: vi.fn(async () => [
        {
          id: endpointId,
          workspaceId: WORKSPACE_ID,
          url: "https://webhooks.merchant.example/pix",
          isActive: true,
          isInternalDemo: false,
          simulateMode: "NONE",
          createdAt: nowIso,
        },
      ]),
      createEndpoint: vi.fn(async () => ({
        id: endpointId,
        workspaceId: WORKSPACE_ID,
        url: "https://webhooks.merchant.example/pix",
        isActive: true,
        isInternalDemo: false,
        simulateMode: "NONE",
        createdAt: nowIso,
        secret: "whsec_created_once_only_value",
      })),
      updateEndpoint: vi.fn(async (_ws, _id, input) => ({
        id: endpointId,
        workspaceId: WORKSPACE_ID,
        url: "https://webhooks.merchant.example/pix",
        isActive: input.isActive ?? true,
        isInternalDemo: false,
        simulateMode: input.simulateMode ?? "NONE",
        createdAt: nowIso,
      })),
      listDeliveries: vi.fn(async () => ({
        data: [
          {
            id: deliveryId,
            eventId,
            eventType: "charge.paid",
            endpointId,
            endpointUrl: "https://webhooks.merchant.example/pix",
            status: "DEAD_LETTER",
            attemptsCount: 5,
            nextRetryAt: null,
            lastAttemptAt: nowIso,
            createdAt: nowIso,
          },
        ],
        pagination: { limit: 20, offset: 0, count: 1 },
      })),
      getDeliveryById: vi.fn(async () => ({
        id: deliveryId,
        eventId,
        eventType: "charge.paid",
        endpointId,
        endpointUrl: "https://webhooks.merchant.example/pix",
        status: "DEAD_LETTER",
        attemptsCount: 2,
        nextRetryAt: null,
        lastAttemptAt: nowIso,
        createdAt: nowIso,
        payload: { charge: { id: "chg_1" } },
        attempts: [
          {
            id: randomUUID(),
            deliveryId,
            attemptNumber: 1,
            httpStatus: 500,
            latencyMs: 32,
            requestHeaders: { "X-PixForge-Signature": "t=1,v1=abc" },
            responseBody: "Internal Error",
            errorMessage: "HTTP 500",
            isManualReplay: false,
            startedAt: nowIso,
            completedAt: nowIso,
          },
          {
            id: randomUUID(),
            deliveryId,
            attemptNumber: 2,
            httpStatus: 200,
            latencyMs: 14,
            requestHeaders: { "X-PixForge-Signature": "t=2,v1=def" },
            responseBody: '{"ok":true}',
            errorMessage: null,
            isManualReplay: true,
            startedAt: nowIso,
            completedAt: nowIso,
          },
        ],
      })),
      replayDelivery: vi.fn(async () => ({
        deliveryId,
        queued: true,
        jobId: `replay-${deliveryId}-1`,
      })),
    };

    const { apiKeyStore, redisClient } = createAuthDeps();
    const app = await buildApp({
      apiKeyStore,
      rateLimit: { redisClient },
      webhooksService,
    });

    const authHeaders = { authorization: `Bearer ${VALID_API_KEY}` };

    const createRes = await app.inject({
      method: "POST",
      url: "/v1/webhooks/endpoints",
      headers: authHeaders,
      payload: { url: "https://webhooks.merchant.example/pix" },
    });
    expect(createRes.statusCode).toBe(201);
    expect(createRes.json().secret).toBe("whsec_created_once_only_value");

    const listRes = await app.inject({
      method: "GET",
      url: "/v1/webhooks/endpoints",
      headers: authHeaders,
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().data[0].secret).toBeUndefined();

    const patchRes = await app.inject({
      method: "PATCH",
      url: `/v1/webhooks/endpoints/${endpointId}`,
      headers: authHeaders,
      payload: { isActive: false, simulateMode: "FLAKY" },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().simulateMode).toBe("FLAKY");

    const emptyPatch = await app.inject({
      method: "PATCH",
      url: `/v1/webhooks/endpoints/${endpointId}`,
      headers: authHeaders,
      payload: {},
    });
    expect(emptyPatch.statusCode).toBe(400);
    expect(emptyPatch.json().error.code).toBe("VALIDATION_ERROR");

    const deliveriesRes = await app.inject({
      method: "GET",
      url: "/v1/webhooks/deliveries?status=DEAD_LETTER",
      headers: authHeaders,
    });
    expect(deliveriesRes.statusCode).toBe(200);
    expect(deliveriesRes.json().data).toHaveLength(1);

    const detailRes = await app.inject({
      method: "GET",
      url: `/v1/webhooks/deliveries/${deliveryId}`,
      headers: authHeaders,
    });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.json().attempts).toHaveLength(2);
    expect(detailRes.json().attempts[1].isManualReplay).toBe(true);

    const replayRes = await app.inject({
      method: "POST",
      url: `/v1/webhooks/deliveries/${deliveryId}/replay`,
      headers: authHeaders,
    });
    expect(replayRes.statusCode).toBe(202);
    expect(replayRes.json()).toEqual({
      deliveryId,
      queued: true,
      jobId: `replay-${deliveryId}-1`,
    });

    await app.close();
  });
});
