import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  demoSessionResponseSchema,
  type ChargeResponse,
  type RealtimeEvent,
} from "@pixforge/shared";
import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import type { Database } from "../src/db/index.js";
import { decryptSecret, encryptSecret, sha256Hex } from "../src/lib/crypto.js";
import type { ApiKeyAuthStore } from "../src/middlewares/apiKeyAuth.js";
import type { RateLimitRedisClient } from "../src/middlewares/rateLimit.js";
import { createChargesService } from "../src/modules/charges/charges.service.js";
import { createDemoService } from "../src/modules/demo/demo.service.js";
import {
  createInMemoryEventBus,
  createRealtimeEventBus,
  getWorkspaceEventChannel,
  type RedisPubSubPublisher,
  type RedisPubSubSubscriber,
} from "../src/realtime/eventBus.js";
import { formatSseFrame, formatSseHeartbeat } from "../src/realtime/sse.routes.js";
import { executeWebhookDeliveryAttempt } from "../src/workers/webhook.worker.js";

const MASTER_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const VALID_API_KEY = "sk_test_pixforge_realtime_test_key_01";
const WORKSPACE_A = "00000000-0000-4000-8000-000000000001";
const WORKSPACE_B = "00000000-0000-4000-8000-000000000099";
const API_KEY_ID = "00000000-0000-4000-8000-000000000002";

function sampleCharge(workspaceId: string, status: "PENDING" | "PAID" = "PAID"): ChargeResponse {
  const now = "2026-12-16T22:00:00.000Z";
  return {
    id: randomUUID(),
    workspaceId,
    externalId: "ord-1",
    amountCents: 4990,
    status,
    description: "Pix Demo",
    pixEmvPayload: "000201...pixforge.simulated.non-bcb...6304ABCD",
    metadata: {},
    expiresAt: "2026-12-16T22:30:00.000Z",
    paidAt: status === "PAID" ? now : null,
    createdAt: now,
    updatedAt: now,
  };
}

describe("Realtime EventBus (Redis Pub/Sub & In-Memory Fallback)", () => {
  it("isolates events by workspace and cleans up subscribers without leaks", async () => {
    const bus = createInMemoryEventBus();
    const receivedA: RealtimeEvent[] = [];
    const receivedB: RealtimeEvent[] = [];

    const unsubA = await bus.subscribe(WORKSPACE_A, (ev) => receivedA.push(ev));
    const unsubB = await bus.subscribe(WORKSPACE_B, (ev) => receivedB.push(ev));

    expect(bus.getActiveSubscriberCount()).toBe(2);
    expect(bus.getActiveSubscriberCount(WORKSPACE_A)).toBe(1);

    const eventForA: RealtimeEvent = {
      id: randomUUID(),
      type: "charge.paid",
      workspaceId: WORKSPACE_A,
      timestamp: "2026-12-16T22:00:00.000Z",
      data: { charge: sampleCharge(WORKSPACE_A, "PAID") },
    };

    await bus.publish(eventForA);

    expect(receivedA).toHaveLength(1);
    expect(receivedA[0]?.type).toBe("charge.paid");
    expect(receivedB).toHaveLength(0);

    await unsubA();
    await unsubA(); // idempotent unsubscribe
    expect(bus.getActiveSubscriberCount(WORKSPACE_A)).toBe(0);
    expect(bus.getActiveSubscriberCount()).toBe(1);

    await unsubB();
    expect(bus.getActiveSubscriberCount()).toBe(0);
    await bus.close();
  });

  it("uses dedicated Redis subscriber with ref-counted subscribe/unsubscribe and falls back on publish error", async () => {
    const emitter = new EventEmitter();
    const pubPublish = vi.fn(async (channel: string, message: string) => {
      emitter.emit("message", channel, message);
      return 1;
    });
    const subSubscribe = vi.fn(async () => 1);
    const subUnsubscribe = vi.fn(async () => 0);

    const pubClient: RedisPubSubPublisher = {
      publish: pubPublish,
      quit: vi.fn(async () => "OK"),
      disconnect: vi.fn(),
    };
    const subClient: RedisPubSubSubscriber = {
      subscribe: subSubscribe,
      unsubscribe: subUnsubscribe,
      on: (event, listener) => emitter.on(event, listener),
      off: (event, listener) => emitter.off(event, listener),
      quit: vi.fn(async () => "OK"),
      disconnect: vi.fn(),
    };

    const bus = createRealtimeEventBus({ mode: "redis", pubClient, subClient });
    const received1: RealtimeEvent[] = [];
    const received2: RealtimeEvent[] = [];

    const unsub1 = await bus.subscribe(WORKSPACE_A, (ev) => received1.push(ev));
    const unsub2 = await bus.subscribe(WORKSPACE_A, (ev) => received2.push(ev));

    // Two listeners on the same workspace -> only 1 Redis SUBSCRIBE call
    expect(subSubscribe).toHaveBeenCalledTimes(1);
    expect(subSubscribe).toHaveBeenCalledWith(getWorkspaceEventChannel(WORKSPACE_A));

    const event: RealtimeEvent = {
      id: randomUUID(),
      type: "charge.created",
      workspaceId: WORKSPACE_A,
      timestamp: "2026-12-16T22:00:00.000Z",
      data: { charge: sampleCharge(WORKSPACE_A, "PENDING") },
    };

    await bus.publish(event);
    expect(pubPublish).toHaveBeenCalledTimes(1);
    expect(received1).toHaveLength(1);
    expect(received2).toHaveLength(1);

    // First unsubscribe does NOT unsubscribe Redis yet
    await unsub1();
    expect(subUnsubscribe).toHaveBeenCalledTimes(0);

    // Fallback test when Redis publish fails
    pubPublish.mockRejectedValueOnce(new Error("Redis offline"));
    await bus.publish(event);
    expect(received2).toHaveLength(2);

    // Last unsubscribe cleans up Redis channel subscription
    await unsub2();
    expect(subUnsubscribe).toHaveBeenCalledTimes(1);
    expect(subUnsubscribe).toHaveBeenCalledWith(getWorkspaceEventChannel(WORKSPACE_A));

    await bus.close();
  });
});

describe("SSE Framing & Live Stream Endpoint (GET /v1/events/stream)", () => {
  it("formats RFC-compliant SSE event frames and heartbeat comments", () => {
    const frame = formatSseFrame({
      id: "evt-123",
      event: "charge.paid",
      data: { ok: true },
    });
    expect(frame).toBe('id: evt-123\nevent: charge.paid\ndata: {"ok":true}\n\n');
    expect(formatSseHeartbeat("ping")).toBe(": ping\n\n");
  });

  it("streams connected frame, live workspace events, heartbeat, and cleans up on close via ?apiKey=", async () => {
    const eventBus = createInMemoryEventBus();
    const validHash = sha256Hex(VALID_API_KEY);

    const apiKeyStore: ApiKeyAuthStore = {
      async findActiveByHash(hash) {
        if (hash !== validHash) return null;
        return {
          id: API_KEY_ID,
          workspaceId: WORKSPACE_A,
          name: "SSE Test Key",
          keyPrefix: "sk_test_pixforge",
          rateLimitRpm: 100,
          workspaceExpiresAt: null,
        };
      },
      async touchLastUsed() {},
    };

    const redisClient: RateLimitRedisClient = {
      async eval(_s, _n, _k, windowMs) {
        return [1, Number(windowMs)];
      },
    };

    const app = await buildApp({
      apiKeyStore,
      rateLimit: { redisClient },
      eventBus,
      sseHeartbeatMs: 60,
    });

    // Reject unauthenticated SSE request
    const unauth = await app.inject({ method: "GET", url: "/v1/events/stream" });
    expect(unauth.statusCode).toBe(401);

    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const controller = new AbortController();

    const response = await fetch(
      `${address}/v1/events/stream?apiKey=${encodeURIComponent(VALID_API_KEY)}`,
      { signal: controller.signal }
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("cache-control")).toContain("no-cache");
    expect(response.headers.get("x-accel-buffering")).toBe("no");

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const readUntil = async (needle: string): Promise<void> => {
      const deadline = Date.now() + 3_000;
      while (!buffer.includes(needle) && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
      }
      expect(buffer).toContain(needle);
    };

    // 1. Immediate connected event
    await readUntil("event: connected");
    expect(eventBus.getActiveSubscriberCount(WORKSPACE_A)).toBe(1);

    // 2. Live pushed event
    await eventBus.publish({
      id: randomUUID(),
      type: "charge.paid",
      workspaceId: WORKSPACE_A,
      timestamp: "2026-12-16T22:05:00.000Z",
      data: { charge: sampleCharge(WORKSPACE_A, "PAID") },
    });
    await readUntil("event: charge.paid");

    // 3. Periodic heartbeat comment
    await readUntil(": ping");

    // 4. Disconnect cleans up subscriber
    controller.abort();
    await reader.cancel().catch(() => {});

    // Wait briefly for server-side close handler
    await new Promise((r) => setTimeout(r, 80));
    expect(eventBus.getActiveSubscriberCount(WORKSPACE_A)).toBe(0);

    await app.close();
    await eventBus.close();
  });
});

describe("Live Event Emission (Charges & Webhook Worker)", () => {
  it("emits charge.created and charge.paid on eventBus", async () => {
    const eventBus = createInMemoryEventBus();
    const emitted: RealtimeEvent[] = [];
    await eventBus.subscribe(WORKSPACE_A, (ev) => emitted.push(ev));

    const now = new Date("2026-12-16T22:00:00.000Z");
    const expiresAt = new Date("2026-12-16T22:30:00.000Z");
    const chargeId = randomUUID();
    const createdEventId = randomUUID();
    const paidEventId = randomUUID();

    let insertCall = 0;
    const txMock = {
      insert: vi.fn(() => ({
        values: vi.fn((vals: Record<string, unknown>) => ({
          returning: vi.fn(async () => {
            insertCall += 1;
            if (insertCall === 1) {
              return [
                {
                  id: vals.id ?? chargeId,
                  workspaceId: WORKSPACE_A,
                  externalId: vals.externalId ?? null,
                  amountCents: vals.amountCents ?? 4990,
                  status: "PENDING",
                  description: vals.description ?? null,
                  pixEmvPayload: vals.pixEmvPayload ?? "SIM",
                  metadata: vals.metadata ?? {},
                  expiresAt: vals.expiresAt ?? expiresAt,
                  paidAt: null,
                  createdAt: now,
                  updatedAt: now,
                },
              ];
            }
            return [{ id: insertCall === 2 ? createdEventId : paidEventId, type: vals.type }];
          }),
        })),
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            for: vi.fn(async () => [
              {
                id: chargeId,
                workspaceId: WORKSPACE_A,
                externalId: null,
                amountCents: 4990,
                status: "PENDING",
                description: "Demo",
                pixEmvPayload: "SIM",
                metadata: {},
                expiresAt,
                paidAt: null,
                createdAt: now,
                updatedAt: now,
              },
            ]),
          })),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn(() => ({
            returning: vi.fn(async () => [
              {
                id: chargeId,
                workspaceId: WORKSPACE_A,
                externalId: null,
                amountCents: 4990,
                status: "PAID",
                description: "Demo",
                pixEmvPayload: "SIM",
                metadata: {},
                expiresAt,
                paidAt: now,
                createdAt: now,
                updatedAt: now,
              },
            ]),
          })),
        })),
      })),
    };

    const fakeDb = {
      transaction: async <T>(cb: (tx: typeof txMock) => Promise<T>) => cb(txMock),
    } as unknown as Database;

    const service = createChargesService(fakeDb, () => now, eventBus);

    await service.createCharge(WORKSPACE_A, {
      amountCents: 4990,
      description: "Demo",
      expiresInSeconds: 1800,
      metadata: {},
    });

    await service.simulatePayCharge(WORKSPACE_A, chargeId);

    // Flush microtasks for fire-and-forget publish
    await new Promise((r) => setTimeout(r, 10));

    expect(emitted.map((e) => e.type)).toEqual(["charge.created", "charge.paid"]);
    await eventBus.close();
  });

  it("emits webhook.attempt and webhook.delivered / webhook.dead_letter from webhook worker", async () => {
    const eventBus = createInMemoryEventBus();
    const emitted: RealtimeEvent[] = [];
    await eventBus.subscribe(WORKSPACE_A, (ev) => emitted.push(ev));

    const deliveryId = randomUUID();
    const endpointId = randomUUID();
    const eventId = randomUUID();
    const encrypted = encryptSecret("whsec_live_test_secret_1234", MASTER_KEY);
    const now = new Date("2026-12-16T22:10:00.000Z");

    const buildFakeWorkerDb = (simulateMode: "NONE" | "HTTP_500"): Database => {
      let selectCalls = 0;
      const txMock = {
        insert: vi.fn(() => ({ values: vi.fn(async () => {}) })),
        update: vi.fn(() => ({
          set: vi.fn(() => ({ where: vi.fn(async () => {}) })),
        })),
      };

      return {
        select: vi.fn(() => {
          selectCalls += 1;
          if (selectCalls === 1) {
            return {
              from: () => ({
                innerJoin: () => ({
                  innerJoin: () => ({
                    where: () => ({
                      limit: async () => [
                        {
                          deliveryId,
                          deliveryStatus: "PENDING",
                          attemptsCount: 0,
                          workspaceId: WORKSPACE_A,
                          endpointId,
                          endpointUrl: "http://127.0.0.1:3333/internal/demo-webhook",
                          secretEncrypted: encrypted,
                          isActive: true,
                          isInternalDemo: true,
                          simulateMode,
                          eventId,
                          eventType: "charge.paid",
                          eventPayload: { charge: { id: "chg_1" } },
                          eventCreatedAt: now,
                        },
                      ],
                    }),
                  }),
                }),
              }),
            };
          }
          return {
            from: () => ({
              where: async () => [{ maxAttempt: 0 }],
            }),
          };
        }),
        transaction: async <T>(cb: (tx: typeof txMock) => Promise<T>) => cb(txMock),
      } as unknown as Database;
    };

    // 1. Delivered scenario (simulateMode: NONE)
    await executeWebhookDeliveryAttempt(
      { deliveryId, isManualReplay: false },
      { bullAttemptNumber: 1, maxAttempts: 5 },
      {
        database: buildFakeWorkerDb("NONE"),
        masterKeyHex: MASTER_KEY,
        nowProvider: () => now,
        eventBus,
      }
    );

    // 2. Dead-letter scenario (final attempt with HTTP_500)
    await expect(
      executeWebhookDeliveryAttempt(
        { deliveryId, isManualReplay: false },
        { bullAttemptNumber: 5, maxAttempts: 5 },
        {
          database: buildFakeWorkerDb("HTTP_500"),
          masterKeyHex: MASTER_KEY,
          nowProvider: () => now,
          eventBus,
        }
      )
    ).rejects.toThrow();

    expect(emitted.map((e) => e.type)).toEqual([
      "webhook.attempt",
      "webhook.delivered",
      "webhook.attempt",
      "webhook.dead_letter",
    ]);

    await eventBus.close();
  });
});

describe("Zero-Friction Demo Provisioning (POST /v1/demo/session)", () => {
  it("atomically creates demo workspace (+24h), SHA-256 api key, and AES-256-GCM internal endpoint", async () => {
    const now = new Date("2026-12-16T22:00:00.000Z");
    const wsId = randomUUID();
    const epId = randomUUID();
    const insertedRows: Array<Record<string, unknown>> = [];

    let insertIdx = 0;
    const txMock = {
      insert: vi.fn(() => ({
        values: vi.fn((vals: Record<string, unknown>) => {
          insertedRows.push(vals);
          insertIdx += 1;
          if (insertIdx === 1) {
            return {
              returning: async () => [{ id: wsId, ...vals }],
            };
          }
          if (insertIdx === 2) {
            return Promise.resolve();
          }
          return {
            returning: async () => [{ id: epId, ...vals }],
          };
        }),
      })),
    };

    const fakeDb = {
      transaction: async <T>(cb: (tx: typeof txMock) => Promise<T>) => cb(txMock),
    } as unknown as Database;

    const demoService = createDemoService({
      database: fakeDb,
      masterKeyHex: MASTER_KEY,
      demoWebhookBaseUrl: "http://127.0.0.1:3333",
      nowProvider: () => now,
    });

    const session = await demoService.createDemoSession();
    expect(demoSessionResponseSchema.safeParse(session).success).toBe(true);
    expect(session.workspaceId).toBe(wsId);
    expect(session.apiKey.startsWith("sk_test_")).toBe(true);
    expect(session.endpoint.id).toBe(epId);
    expect(session.endpoint.simulateMode).toBe("NONE");
    expect(session.endpoint.secret.startsWith("whsec_")).toBe(true);
    expect(session.expiresAt).toBe("2026-12-17T22:00:00.000Z");

    // Verify stored API key only keeps SHA-256 hash (never raw key)
    const apiKeyRow = insertedRows[1]!;
    expect(apiKeyRow.keyHash).toBe(sha256Hex(session.apiKey));
    expect(apiKeyRow.keyPrefix).toBe(session.apiKey.slice(0, 16));

    // Verify stored webhook secret is AES-256-GCM encrypted and decrypts back to returned secret
    const endpointRow = insertedRows[2]!;
    expect(endpointRow.isInternalDemo).toBe(true);
    expect(endpointRow.secretEncrypted).not.toBe(session.endpoint.secret);
    expect(decryptSecret(String(endpointRow.secretEncrypted), MASTER_KEY)).toBe(
      session.endpoint.secret
    );
  });

  it("serves POST /v1/demo/session without auth and enforces dedicated IP rate limiting", async () => {
    const counts = new Map<string, number>();
    const redisClient: RateLimitRedisClient = {
      async eval(_script, _n, key, windowMs) {
        const next = (counts.get(key) ?? 0) + 1;
        counts.set(key, next);
        return [next, Number(windowMs)];
      },
    };

    const demoService = {
      createDemoSession: vi.fn(async () => ({
        workspaceId: WORKSPACE_A,
        apiKey: "sk_test_demo_generated_key_000001",
        expiresAt: "2026-12-17T22:00:00.000Z",
        endpoint: {
          id: randomUUID(),
          url: "http://127.0.0.1:3333/internal/demo-webhook",
          simulateMode: "NONE" as const,
          secret: "whsec_demo_generated_secret_0001",
        },
      })),
    };

    const app = await buildApp({
      demoService,
      demoRateLimit: { redisClient, limitRpm: 2 },
    });

    const res1 = await app.inject({ method: "POST", url: "/v1/demo/session" });
    expect(res1.statusCode).toBe(201);
    expect(demoSessionResponseSchema.safeParse(res1.json()).success).toBe(true);
    expect(res1.headers["x-ratelimit-limit"]).toBe("2");
    expect(res1.headers["x-ratelimit-remaining"]).toBe("1");

    const res2 = await app.inject({ method: "POST", url: "/v1/demo/session" });
    expect(res2.statusCode).toBe(201);

    const res3 = await app.inject({ method: "POST", url: "/v1/demo/session" });
    expect(res3.statusCode).toBe(429);
    expect(res3.json().error.code).toBe("DEMO_RATE_LIMIT_EXCEEDED");

    await app.close();
  });
});
