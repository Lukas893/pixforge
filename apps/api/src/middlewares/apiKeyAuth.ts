import { and, eq, isNull } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { db, type Database } from "../db/index.js";
import { apiKeys, workspaces } from "../db/schema.js";
import { sha256Hex } from "../lib/crypto.js";
import { AppError } from "../shared/errors.js";
import type { AuthenticatedApiKey } from "../types/fastify.js";

const API_KEY_PREFIX = "sk_test_";
const MIN_API_KEY_LENGTH = 16;

export interface ApiKeyLookupResult extends AuthenticatedApiKey {
  workspaceExpiresAt: Date | null;
}

export interface ApiKeyAuthStore {
  findActiveByHash(keyHash: string): Promise<ApiKeyLookupResult | null>;
  touchLastUsed(apiKeyId: string, usedAt: Date): Promise<void>;
}

export function createDrizzleApiKeyStore(database: Database = db): ApiKeyAuthStore {
  return {
    async findActiveByHash(keyHash: string): Promise<ApiKeyLookupResult | null> {
      const rows = await database
        .select({
          id: apiKeys.id,
          workspaceId: apiKeys.workspaceId,
          name: apiKeys.name,
          keyPrefix: apiKeys.keyPrefix,
          rateLimitRpm: apiKeys.rateLimitRpm,
          workspaceExpiresAt: workspaces.expiresAt,
        })
        .from(apiKeys)
        .innerJoin(workspaces, eq(apiKeys.workspaceId, workspaces.id))
        .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.revokedAt)))
        .limit(1);

      return rows[0] ?? null;
    },

    async touchLastUsed(apiKeyId: string, usedAt: Date): Promise<void> {
      await database
        .update(apiKeys)
        .set({ lastUsedAt: usedAt })
        .where(eq(apiKeys.id, apiKeyId));
    },
  };
}

export function validateApiKeyFormat(token: string | undefined): string {
  if (!token || !token.startsWith(API_KEY_PREFIX) || token.length < MIN_API_KEY_LENGTH) {
    throw AppError.unauthorized(
      "INVALID_API_KEY_FORMAT",
      "API key must be in the format 'sk_test_...'"
    );
  }
  return token;
}

export function extractBearerApiKey(authorizationHeader?: string): string {
  if (!authorizationHeader) {
    throw AppError.unauthorized(
      "MISSING_API_KEY",
      "Authorization header with Bearer API key is required"
    );
  }

  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  return validateApiKeyFormat(match?.[1]);
}

export interface ApiKeyAuthOptions {
  allowQueryParam?: boolean;
}

export function extractApiKeyFromRequest(
  request: FastifyRequest,
  options: ApiKeyAuthOptions = {}
): string {
  if (request.headers.authorization) {
    return extractBearerApiKey(request.headers.authorization);
  }

  if (options.allowQueryParam) {
    const query = request.query as Record<string, unknown> | undefined;
    const rawQueryKey = query?.apiKey;
    if (typeof rawQueryKey === "string" && rawQueryKey.trim().length > 0) {
      return validateApiKeyFormat(rawQueryKey.trim());
    }
  }

  throw AppError.unauthorized(
    "MISSING_API_KEY",
    options.allowQueryParam
      ? "API key is required via Authorization Bearer header or ?apiKey= query parameter"
      : "Authorization header with Bearer API key is required"
  );
}

export function createApiKeyAuthHook(
  store: ApiKeyAuthStore = createDrizzleApiKeyStore(),
  nowProvider: () => Date = () => new Date(),
  options: ApiKeyAuthOptions = {}
) {
  return async function apiKeyAuthHook(
    request: FastifyRequest,
    _reply: FastifyReply
  ): Promise<void> {
    const rawKey = extractApiKeyFromRequest(request, options);
    const keyHash = sha256Hex(rawKey);

    const record = await store.findActiveByHash(keyHash);
    if (!record) {
      throw AppError.unauthorized("INVALID_API_KEY", "Invalid or revoked API key");
    }

    const now = nowProvider();
    if (record.workspaceExpiresAt && record.workspaceExpiresAt.getTime() <= now.getTime()) {
      throw AppError.unauthorized("WORKSPACE_EXPIRED", "Workspace has expired");
    }

    request.workspaceId = record.workspaceId;
    request.apiKey = {
      id: record.id,
      workspaceId: record.workspaceId,
      name: record.name,
      keyPrefix: record.keyPrefix,
      rateLimitRpm: record.rateLimitRpm,
    };

    // Update last_used_at asynchronously without blocking the HTTP response
    void store.touchLastUsed(record.id, now).catch((err) => {
      request.log.warn(
        { err, apiKeyId: record.id },
        "Failed to asynchronously update api_keys.last_used_at"
      );
    });
  };
}
