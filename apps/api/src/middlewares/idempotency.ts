import { and, eq } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { db, type Database } from "../db/index.js";
import { idempotencyKeys, type IdempotencyStatus } from "../db/schema.js";
import { hashNormalizedRequestBody } from "../lib/crypto.js";
import { AppError } from "../shared/errors.js";

const DEFAULT_LOCK_TTL_MS = 60_000;
const DEFAULT_KEY_TTL_MS = 24 * 60 * 60 * 1_000;
const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

export interface IdempotencyRecord {
  id: string;
  workspaceId: string;
  key: string;
  requestHash: string;
  responseStatus: number | null;
  responseBody: Record<string, unknown> | null;
  status: IdempotencyStatus;
  lockedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
}

export interface IdempotencyStore {
  tryAcquireLock(input: {
    workspaceId: string;
    key: string;
    requestHash: string;
    lockedAt: Date;
    expiresAt: Date;
  }): Promise<IdempotencyRecord | null>;
  findByWorkspaceAndKey(
    workspaceId: string,
    key: string
  ): Promise<IdempotencyRecord | null>;
  tryTakeoverStaleLock(input: {
    id: string;
    previousLockedAt: Date | null;
    newLockedAt: Date;
    expiresAt: Date;
  }): Promise<boolean>;
  markCompleted(input: {
    id: string;
    responseStatus: number;
    responseBody: Record<string, unknown> | null;
  }): Promise<void>;
  releaseLock(id: string): Promise<void>;
}

export type IdempotencyDecision =
  | { action: "replay"; statusCode: number; body: Record<string, unknown> | null }
  | { action: "conflict_mismatch" }
  | { action: "conflict_in_progress" }
  | { action: "takeover_stale" };

export function evaluateIdempotencyConflict(
  existing: Pick<
    IdempotencyRecord,
    "requestHash" | "status" | "responseStatus" | "responseBody" | "lockedAt"
  >,
  incomingRequestHash: string,
  now: Date,
  lockTtlMs: number = DEFAULT_LOCK_TTL_MS
): IdempotencyDecision {
  if (existing.requestHash !== incomingRequestHash) {
    return { action: "conflict_mismatch" };
  }

  if (existing.status === "COMPLETED") {
    return {
      action: "replay",
      statusCode: existing.responseStatus ?? 200,
      body: existing.responseBody,
    };
  }

  // status === "PROCESSING"
  if (existing.lockedAt) {
    const lockAgeMs = now.getTime() - existing.lockedAt.getTime();
    if (lockAgeMs < lockTtlMs) {
      return { action: "conflict_in_progress" };
    }
  }

  return { action: "takeover_stale" };
}

export function createDrizzleIdempotencyStore(database: Database = db): IdempotencyStore {
  return {
    async tryAcquireLock(input): Promise<IdempotencyRecord | null> {
      const inserted = await database
        .insert(idempotencyKeys)
        .values({
          workspaceId: input.workspaceId,
          key: input.key,
          requestHash: input.requestHash,
          status: "PROCESSING",
          lockedAt: input.lockedAt,
          expiresAt: input.expiresAt,
        })
        .onConflictDoNothing({
          target: [idempotencyKeys.workspaceId, idempotencyKeys.key],
        })
        .returning();

      return inserted[0] ?? null;
    },

    async findByWorkspaceAndKey(
      workspaceId: string,
      key: string
    ): Promise<IdempotencyRecord | null> {
      const rows = await database
        .select()
        .from(idempotencyKeys)
        .where(
          and(eq(idempotencyKeys.workspaceId, workspaceId), eq(idempotencyKeys.key, key))
        )
        .limit(1);

      return rows[0] ?? null;
    },

    async tryTakeoverStaleLock(input): Promise<boolean> {
      const conditions = [
        eq(idempotencyKeys.id, input.id),
        eq(idempotencyKeys.status, "PROCESSING"),
      ];
      if (input.previousLockedAt) {
        conditions.push(eq(idempotencyKeys.lockedAt, input.previousLockedAt));
      }

      const updated = await database
        .update(idempotencyKeys)
        .set({
          lockedAt: input.newLockedAt,
          expiresAt: input.expiresAt,
        })
        .where(and(...conditions))
        .returning({ id: idempotencyKeys.id });

      return updated.length > 0;
    },

    async markCompleted(input): Promise<void> {
      await database
        .update(idempotencyKeys)
        .set({
          status: "COMPLETED",
          responseStatus: input.responseStatus,
          responseBody: input.responseBody,
          lockedAt: null,
        })
        .where(eq(idempotencyKeys.id, input.id));
    },

    async releaseLock(id: string): Promise<void> {
      await database
        .delete(idempotencyKeys)
        .where(and(eq(idempotencyKeys.id, id), eq(idempotencyKeys.status, "PROCESSING")));
    },
  };
}

export interface IdempotencyMiddlewareOptions {
  store?: IdempotencyStore;
  required?: boolean;
  lockTtlMs?: number;
  keyTtlMs?: number;
  nowProvider?: () => Date;
}

export function createIdempotencyHooks(options: IdempotencyMiddlewareOptions = {}) {
  const store = options.store ?? createDrizzleIdempotencyStore();
  const required = options.required ?? false;
  const lockTtlMs = options.lockTtlMs ?? DEFAULT_LOCK_TTL_MS;
  const keyTtlMs = options.keyTtlMs ?? DEFAULT_KEY_TTL_MS;
  const nowProvider = options.nowProvider ?? (() => new Date());

  async function preHandler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const rawHeader = request.headers["idempotency-key"];

    if (rawHeader === undefined) {
      if (required) {
        throw AppError.badRequest(
          "MISSING_IDEMPOTENCY_KEY",
          "Idempotency-Key header is required for this endpoint"
        );
      }
      return;
    }

    if (Array.isArray(rawHeader)) {
      throw AppError.badRequest(
        "INVALID_IDEMPOTENCY_KEY",
        "Multiple Idempotency-Key headers are not allowed"
      );
    }

    const key = rawHeader.trim();
    if (key.length === 0 || key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw AppError.badRequest(
        "INVALID_IDEMPOTENCY_KEY",
        `Idempotency-Key must be between 1 and ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`
      );
    }

    const workspaceId = request.workspaceId;
    const requestHash = hashNormalizedRequestBody(request.body);
    const now = nowProvider();
    const expiresAt = new Date(now.getTime() + keyTtlMs);

    const acquired = await store.tryAcquireLock({
      workspaceId,
      key,
      requestHash,
      lockedAt: now,
      expiresAt,
    });

    if (acquired) {
      request.idempotencyContext = {
        recordId: acquired.id,
        workspaceId,
        key,
        requestHash,
        replayed: false,
      };
      return;
    }

    // Conflict on UNIQUE(workspace_id, key) -> inspect existing record
    const existing = await store.findByWorkspaceAndKey(workspaceId, key);
    if (!existing) {
      // Transient deletion race between insert and select -> ask client to retry
      throw AppError.conflict(
        "IDEMPOTENCY_IN_PROGRESS",
        "A concurrent request with this Idempotency-Key is currently being processed"
      );
    }

    const decision = evaluateIdempotencyConflict(existing, requestHash, now, lockTtlMs);

    if (decision.action === "conflict_mismatch") {
      throw AppError.conflict(
        "IDEMPOTENCY_KEY_CONFLICT",
        "Idempotency-Key was already used with a different request payload"
      );
    }

    if (decision.action === "conflict_in_progress") {
      throw AppError.conflict(
        "IDEMPOTENCY_IN_PROGRESS",
        "A request with this Idempotency-Key is already in progress"
      );
    }

    if (decision.action === "replay") {
      request.idempotencyContext = {
        recordId: existing.id,
        workspaceId,
        key,
        requestHash,
        replayed: true,
      };
      reply.header("Idempotency-Replayed", "true");
      await reply.status(decision.statusCode).send(decision.body);
      return;
    }

    // decision.action === "takeover_stale"
    const tookOver = await store.tryTakeoverStaleLock({
      id: existing.id,
      previousLockedAt: existing.lockedAt,
      newLockedAt: now,
      expiresAt,
    });

    if (!tookOver) {
      throw AppError.conflict(
        "IDEMPOTENCY_IN_PROGRESS",
        "A concurrent request with this Idempotency-Key is already in progress"
      );
    }

    request.idempotencyContext = {
      recordId: existing.id,
      workspaceId,
      key,
      requestHash,
      replayed: false,
    };
  }

  async function onSend(
    request: FastifyRequest,
    reply: FastifyReply,
    payload: unknown
  ): Promise<unknown> {
    const ctx = request.idempotencyContext;
    if (!ctx || ctx.replayed) {
      return payload;
    }

    const statusCode = reply.statusCode;

    if (statusCode >= 500) {
      // Release lock on 5xx so caller can safely retry with the same Idempotency-Key
      await store.releaseLock(ctx.recordId).catch((err) => {
        request.log.warn(
          { err, idempotencyId: ctx.recordId },
          "Failed to release idempotency lock after 5xx response"
        );
      });
      return payload;
    }

    let parsedBody: Record<string, unknown> | null = null;
    if (typeof payload === "string" && payload.length > 0) {
      try {
        const json: unknown = JSON.parse(payload);
        if (json !== null && typeof json === "object" && !Array.isArray(json)) {
          parsedBody = json as Record<string, unknown>;
        }
      } catch {
        parsedBody = null;
      }
    } else if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
      parsedBody = payload as Record<string, unknown>;
    }

    await store.markCompleted({
      id: ctx.recordId,
      responseStatus: statusCode,
      responseBody: parsedBody,
    });

    return payload;
  }

  return { preHandler, onSend };
}
