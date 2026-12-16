import { randomUUID } from "node:crypto";
import type { ChargeResponse } from "@pixforge/shared";
import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { sha256Hex } from "../src/lib/crypto.js";
import type { ApiKeyAuthStore } from "../src/middlewares/apiKeyAuth.js";
import {
  evaluateIdempotencyConflict,
  type IdempotencyRecord,
  type IdempotencyStore,
} from "../src/middlewares/idempotency.js";
import type { RateLimitRedisClient } from "../src/middlewares/rateLimit.js";
import type { ChargesService } from "../src/modules/charges/charges.service.js";
import { AppError } from "../src/shared/errors.js";

const VALID_API_KEY = "sk_test_pixforge_unit_test_key_0001";
const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const API_KEY_ID = "00000000-0000-4000-8000-000000000002";

function createInMemoryIdempotencyStore(): {
  store: IdempotencyStore;
  records: Map<string, IdempotencyRecord>;
} {
  const records = new Map<string, IdempotencyRecord>();
  const compositeKey = (workspaceId: string, key: string) => `${workspaceId}:${key}`;

  const store: IdempotencyStore = {
    async tryAcquireLock(input) {
      const ck = compositeKey(input.workspaceId, input.key);
      if (records.has(ck)) {
        return null;
      }
      const record: IdempotencyRecord = {
        id: randomUUID(),
        workspaceId: input.workspaceId,
        key: input.key,
        requestHash: input.requestHash,
        responseStatus: null,
        responseBody: null,
        status: "PROCESSING",
        lockedAt: input.lockedAt,
        expiresAt: input.expiresAt,
        createdAt: input.lockedAt,
      };
      records.set(ck, record);
      return record;
    },

    async findByWorkspaceAndKey(workspaceId, key) {
      return records.get(compositeKey(workspaceId, key)) ?? null;
    },

    async tryTakeoverStaleLock(input) {
      for (const rec of records.values()) {
        if (rec.id === input.id && rec.status === "PROCESSING") {
          rec.lockedAt = input.newLockedAt;
          rec.expiresAt = input.expiresAt;
          return true;
        }
      }
      return false;
    },

    async markCompleted(input) {
      for (const rec of records.values()) {
        if (rec.id === input.id) {
          rec.status = "COMPLETED";
          rec.responseStatus = input.responseStatus;
          rec.responseBody = input.responseBody;
          rec.lockedAt = null;
        }
      }
    },

    async releaseLock(id) {
      for (const [k, rec] of records.entries()) {
        if (rec.id === id && rec.status === "PROCESSING") {
          records.delete(k);
        }
      }
    },
  };

  return { store, records };
}

function createMockApiKeyStore(overrides?: Partial<ApiKeyAuthStore>): {
  store: ApiKeyAuthStore;
  touchLastUsed: ReturnType<typeof vi.fn>;
} {
  const validHash = sha256Hex(VALID_API_KEY);
  const touchLastUsed = vi.fn(async () => {});

  const store: ApiKeyAuthStore = {
    async findActiveByHash(keyHash) {
      if (keyHash !== validHash) return null;
      return {
        id: API_KEY_ID,
        workspaceId: WORKSPACE_ID,
        name: "Unit Test Key",
        keyPrefix: "sk_test_pixforge",
        rateLimitRpm: 2,
        workspaceExpiresAt: null,
      };
    },
    touchLastUsed,
    ...overrides,
  };

  return { store, touchLastUsed };
}

function createInMemoryRedisRateLimiter(): RateLimitRedisClient {
  const counts = new Map<string, number>();
  return {
    async eval(_script, _numkeys, key, windowMs) {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return [next, Number(windowMs)];
    },
  };
}

function makeFakeCharge(amountCents = 4990): ChargeResponse {
  const now = "2026-12-16T21:00:00.000Z";
  return {
    id: randomUUID(),
    workspaceId: WORKSPACE_ID,
    externalId: null,
    amountCents,
    status: "PENDING",
    description: "Test charge",
    pixEmvPayload: "000201...pixforge.simulated.non-bcb...6304ABCD",
    metadata: {},
    expiresAt: "2026-12-16T21:30:00.000Z",
    paidAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

describe("Idempotency Conflict Evaluation (Unit)", () => {
  const now = new Date("2026-12-16T21:10:00.000Z");

  it("returns conflict_mismatch when request hashes differ", () => {
    const decision = evaluateIdempotencyConflict(
      {
        requestHash: "hash-a",
        status: "COMPLETED",
        responseStatus: 201,
        responseBody: { id: "1" },
        lockedAt: null,
      },
      "hash-b",
      now
    );
    expect(decision).toEqual({ action: "conflict_mismatch" });
  });

  it("returns replay when status is COMPLETED and hash matches", () => {
    const decision = evaluateIdempotencyConflict(
      {
        requestHash: "hash-a",
        status: "COMPLETED",
        responseStatus: 201,
        responseBody: { id: "1" },
        lockedAt: null,
      },
      "hash-a",
      now
    );
    expect(decision).toEqual({
      action: "replay",
      statusCode: 201,
      body: { id: "1" },
    });
  });

  it("returns conflict_in_progress when PROCESSING lock is recent", () => {
    const decision = evaluateIdempotencyConflict(
      {
        requestHash: "hash-a",
        status: "PROCESSING",
        responseStatus: null,
        responseBody: null,
        lockedAt: new Date(now.getTime() - 10_000),
      },
      "hash-a",
      now,
      60_000
    );
    expect(decision).toEqual({ action: "conflict_in_progress" });
  });

  it("returns takeover_stale when PROCESSING lock has expired", () => {
    const decision = evaluateIdempotencyConflict(
      {
        requestHash: "hash-a",
        status: "PROCESSING",
        responseStatus: null,
        responseBody: null,
        lockedAt: new Date(now.getTime() - 90_000),
      },
      "hash-a",
      now,
      60_000
    );
    expect(decision).toEqual({ action: "takeover_stale" });
  });
});

describe("API Core — Health, Errors, Auth, Rate Limit & Idempotency", () => {
  it("serves GET /health and standardized 404 on unknown routes", async () => {
    const { store: apiKeyStore } = createMockApiKeyStore();
    const app = await buildApp({
      apiKeyStore,
      rateLimit: { redisClient: createInMemoryRedisRateLimiter() },
    });

    const healthRes = await app.inject({ method: "GET", url: "/health" });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json().status).toBe("ok");

    const notFoundRes = await app.inject({ method: "GET", url: "/does-not-exist" });
    expect(notFoundRes.statusCode).toBe(404);
    expect(notFoundRes.json()).toEqual({
      error: {
        code: "ROUTE_NOT_FOUND",
        message: "Route GET /does-not-exist not found",
      },
    });

    await app.close();
  });

  it("enforces Bearer sk_test_... API key authentication and updates last_used_at asynchronously", async () => {
    const { store: apiKeyStore, touchLastUsed } = createMockApiKeyStore();
    const chargesService: ChargesService = {
      createCharge: vi.fn(async () => makeFakeCharge()),
      listCharges: vi.fn(async () => ({
        data: [],
        pagination: { limit: 20, offset: 0, count: 0 },
      })),
      getChargeById: vi.fn(async () => makeFakeCharge()),
      simulatePayCharge: vi.fn(async () => makeFakeCharge()),
    };

    const app = await buildApp({
      apiKeyStore,
      rateLimit: { redisClient: createInMemoryRedisRateLimiter() },
      chargesService,
    });

    const missingAuth = await app.inject({ method: "GET", url: "/v1/charges" });
    expect(missingAuth.statusCode).toBe(401);
    expect(missingAuth.json().error.code).toBe("MISSING_API_KEY");

    const badFormat = await app.inject({
      method: "GET",
      url: "/v1/charges",
      headers: { authorization: "Bearer pk_live_invalid_prefix" },
    });
    expect(badFormat.statusCode).toBe(401);
    expect(badFormat.json().error.code).toBe("INVALID_API_KEY_FORMAT");

    const unknownKey = await app.inject({
      method: "GET",
      url: "/v1/charges",
      headers: { authorization: "Bearer sk_test_unknown_key_123456" },
    });
    expect(unknownKey.statusCode).toBe(401);
    expect(unknownKey.json().error.code).toBe("INVALID_API_KEY");

    const validRes = await app.inject({
      method: "GET",
      url: "/v1/charges",
      headers: { authorization: `Bearer ${VALID_API_KEY}` },
    });
    expect(validRes.statusCode).toBe(200);
    expect(touchLastUsed).toHaveBeenCalledTimes(1);

    await app.close();
  });

  it("enforces rate limits with X-RateLimit-* headers and handles Redis fallback explicitly", async () => {
    const { store: apiKeyStore } = createMockApiKeyStore();
    const chargesService: ChargesService = {
      createCharge: vi.fn(async () => makeFakeCharge()),
      listCharges: vi.fn(async () => ({
        data: [],
        pagination: { limit: 20, offset: 0, count: 0 },
      })),
      getChargeById: vi.fn(async () => makeFakeCharge()),
      simulatePayCharge: vi.fn(async () => makeFakeCharge()),
    };

    // Normal Redis rate limiting (limit = 2 rpm)
    const app = await buildApp({
      apiKeyStore,
      rateLimit: { redisClient: createInMemoryRedisRateLimiter() },
      chargesService,
    });

    const req1 = await app.inject({
      method: "GET",
      url: "/v1/charges",
      headers: { authorization: `Bearer ${VALID_API_KEY}` },
    });
    expect(req1.statusCode).toBe(200);
    expect(req1.headers["x-ratelimit-limit"]).toBe("2");
    expect(req1.headers["x-ratelimit-remaining"]).toBe("1");
    expect(req1.headers["x-ratelimit-reset"]).toBeDefined();

    const req2 = await app.inject({
      method: "GET",
      url: "/v1/charges",
      headers: { authorization: `Bearer ${VALID_API_KEY}` },
    });
    expect(req2.statusCode).toBe(200);
    expect(req2.headers["x-ratelimit-remaining"]).toBe("0");

    const req3 = await app.inject({
      method: "GET",
      url: "/v1/charges",
      headers: { authorization: `Bearer ${VALID_API_KEY}` },
    });
    expect(req3.statusCode).toBe(429);
    expect(req3.headers["retry-after"]).toBeDefined();
    expect(req3.json().error.code).toBe("RATE_LIMIT_EXCEEDED");
    await app.close();

    // Redis offline fallback (fail_open)
    const brokenRedis: RateLimitRedisClient = {
      async eval() {
        throw new Error("ECONNREFUSED");
      },
    };
    const degradedApp = await buildApp({
      apiKeyStore,
      rateLimit: { redisClient: brokenRedis, onRedisError: "fail_open" },
      chargesService,
    });
    const degradedRes = await degradedApp.inject({
      method: "GET",
      url: "/v1/charges",
      headers: { authorization: `Bearer ${VALID_API_KEY}` },
    });
    expect(degradedRes.statusCode).toBe(200);
    expect(degradedRes.headers["x-ratelimit-status"]).toBe("degraded-redis-unavailable");
    await degradedApp.close();

    // Redis offline strict (fail_closed)
    const closedApp = await buildApp({
      apiKeyStore,
      rateLimit: { redisClient: brokenRedis, onRedisError: "fail_closed" },
      chargesService,
    });
    const closedRes = await closedApp.inject({
      method: "GET",
      url: "/v1/charges",
      headers: { authorization: `Bearer ${VALID_API_KEY}` },
    });
    expect(closedRes.statusCode).toBe(503);
    expect(closedRes.json().error.code).toBe("RATE_LIMIT_UNAVAILABLE");
    await closedApp.close();
  });

  it("replays completed idempotent POST /v1/charges, rejects hash mismatch (409), and rejects concurrent in-progress (409)", async () => {
    const { store: apiKeyStore } = createMockApiKeyStore({
      async findActiveByHash(keyHash) {
        if (keyHash !== sha256Hex(VALID_API_KEY)) return null;
        return {
          id: API_KEY_ID,
          workspaceId: WORKSPACE_ID,
          name: "Unit Test Key",
          keyPrefix: "sk_test_pixforge",
          rateLimitRpm: 100,
          workspaceExpiresAt: null,
        };
      },
    });
    const { store: idempotencyStore, records } = createInMemoryIdempotencyStore();

    const createChargeMock = vi.fn(async (_ws: string, input: { amountCents: number }) =>
      makeFakeCharge(input.amountCents)
    );
    const chargesService: ChargesService = {
      createCharge: createChargeMock,
      listCharges: vi.fn(async () => ({
        data: [],
        pagination: { limit: 20, offset: 0, count: 0 },
      })),
      getChargeById: vi.fn(async () => makeFakeCharge()),
      simulatePayCharge: vi.fn(async () => {
        throw AppError.conflict("CHARGE_NOT_PAYABLE", "Charge already paid");
      }),
    };

    const app = await buildApp({
      apiKeyStore,
      rateLimit: { redisClient: createInMemoryRedisRateLimiter() },
      idempotencyStore,
      chargesService,
    });

    // 1. First request succeeds with 201
    const first = await app.inject({
      method: "POST",
      url: "/v1/charges",
      headers: {
        authorization: `Bearer ${VALID_API_KEY}`,
        "idempotency-key": "idem-charge-1",
      },
      payload: { amountCents: 4990, description: "Plano Pro", metadata: { a: 1, b: 2 } },
    });
    expect(first.statusCode).toBe(201);
    expect(first.headers["idempotency-replayed"]).toBeUndefined();
    expect(createChargeMock).toHaveBeenCalledTimes(1);

    // 2. Replay with same key and semantically identical body (reordered metadata keys)
    const replay = await app.inject({
      method: "POST",
      url: "/v1/charges",
      headers: {
        authorization: `Bearer ${VALID_API_KEY}`,
        "idempotency-key": "idem-charge-1",
      },
      payload: { metadata: { b: 2, a: 1 }, description: "Plano Pro", amountCents: 4990 },
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.headers["idempotency-replayed"]).toBe("true");
    expect(replay.json()).toEqual(first.json());
    expect(createChargeMock).toHaveBeenCalledTimes(1);

    // 3. Same key with different payload -> 409 Conflict
    const mismatch = await app.inject({
      method: "POST",
      url: "/v1/charges",
      headers: {
        authorization: `Bearer ${VALID_API_KEY}`,
        "idempotency-key": "idem-charge-1",
      },
      payload: { amountCents: 9990, description: "Different amount" },
    });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().error.code).toBe("IDEMPOTENCY_KEY_CONFLICT");

    // 4. Concurrent PROCESSING lock -> 409 Conflict
    const inFlightBody = { amountCents: 1500 };
    await idempotencyStore.tryAcquireLock({
      workspaceId: WORKSPACE_ID,
      key: "idem-in-flight",
      requestHash: (await import("../src/lib/crypto.js")).hashNormalizedRequestBody(
        inFlightBody
      ),
      lockedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(records.has(`${WORKSPACE_ID}:idem-in-flight`)).toBe(true);

    const concurrent = await app.inject({
      method: "POST",
      url: "/v1/charges",
      headers: {
        authorization: `Bearer ${VALID_API_KEY}`,
        "idempotency-key": "idem-in-flight",
      },
      payload: inFlightBody,
    });
    expect(concurrent.statusCode).toBe(409);
    expect(concurrent.json().error.code).toBe("IDEMPOTENCY_IN_PROGRESS");

    // 5. Validation error (ZodError) returns standardized 400
    const invalidBody = await app.inject({
      method: "POST",
      url: "/v1/charges",
      headers: { authorization: `Bearer ${VALID_API_KEY}` },
      payload: { amountCents: -50 },
    });
    expect(invalidBody.statusCode).toBe(400);
    expect(invalidBody.json().error.code).toBe("VALIDATION_ERROR");

    // 6. AppError conflict on sandbox pay returns standardized 409
    const payConflict = await app.inject({
      method: "POST",
      url: "/v1/sandbox/charges/00000000-0000-4000-8000-000000000099/pay",
      headers: { authorization: `Bearer ${VALID_API_KEY}` },
    });
    expect(payConflict.statusCode).toBe(409);
    expect(payConflict.json().error.code).toBe("CHARGE_NOT_PAYABLE");

    await app.close();
  });

  it("masks unexpected 500 errors and releases PROCESSING idempotency lock on 5xx", async () => {
    const { store: apiKeyStore } = createMockApiKeyStore();
    const { store: idempotencyStore, records } = createInMemoryIdempotencyStore();
    const chargesService: ChargesService = {
      createCharge: vi.fn(async () => {
        throw new Error("Sensitive DB connection string leak");
      }),
      listCharges: vi.fn(async () => ({
        data: [],
        pagination: { limit: 20, offset: 0, count: 0 },
      })),
      getChargeById: vi.fn(async () => makeFakeCharge()),
      simulatePayCharge: vi.fn(async () => makeFakeCharge()),
    };

    const app = await buildApp({
      apiKeyStore,
      rateLimit: { redisClient: createInMemoryRedisRateLimiter() },
      idempotencyStore,
      chargesService,
    });

    const res = await app.inject({
      method: "POST",
      url: "/v1/charges",
      headers: {
        authorization: `Bearer ${VALID_API_KEY}`,
        "idempotency-key": "idem-will-fail-500",
      },
      payload: { amountCents: 1000 },
    });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected internal error occurred",
      },
    });
    // Lock released so caller can safely retry
    expect(records.has(`${WORKSPACE_ID}:idem-will-fail-500`)).toBe(false);

    await app.close();
  });
});
