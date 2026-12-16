import type { FastifyReply, FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import { redis as defaultRedis } from "../lib/redis.js";
import { AppError } from "../shared/errors.js";

const DEFAULT_WINDOW_MS = 60_000;

// Atomic fixed-window counter with TTL guaranteed on first increment
const RATE_LIMIT_LUA_SCRIPT = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local pttl = redis.call("PTTL", KEYS[1])
if pttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
return { current, pttl }
`;

export interface RateLimitRedisClient {
  eval(
    script: string,
    numkeys: number,
    key: string,
    windowMs: string
  ): Promise<unknown>;
}

export interface RateLimitOptions {
  redisClient?: RateLimitRedisClient;
  windowMs?: number;
  onRedisError?: "fail_open" | "fail_closed";
  nowMs?: () => number;
}

export function createRateLimitHook(options: RateLimitOptions = {}) {
  const client: RateLimitRedisClient = options.redisClient ?? (defaultRedis as unknown as Redis);
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const onRedisError = options.onRedisError ?? "fail_open";
  const nowMs = options.nowMs ?? (() => Date.now());

  return async function rateLimitHook(
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> {
    const apiKey = request.apiKey;
    if (!apiKey) {
      return;
    }

    const limit = apiKey.rateLimitRpm;
    const key = `pixforge:ratelimit:apikey:${apiKey.id}`;

    let count: number;
    let pttlMs: number;

    try {
      const rawResult = await client.eval(RATE_LIMIT_LUA_SCRIPT, 1, key, String(windowMs));
      if (!Array.isArray(rawResult) || rawResult.length < 2) {
        throw new Error("Unexpected Redis rate limit response");
      }
      count = Number(rawResult[0]);
      pttlMs = Math.max(0, Number(rawResult[1]));
    } catch (err) {
      request.log.warn(
        { err, apiKeyId: apiKey.id, strategy: onRedisError },
        "Redis unavailable during rate limit check"
      );

      if (onRedisError === "fail_closed") {
        throw AppError.serviceUnavailable(
          "RATE_LIMIT_UNAVAILABLE",
          "Rate limiter backend is temporarily unavailable"
        );
      }

      const fallbackResetEpoch = Math.ceil((nowMs() + windowMs) / 1000);
      reply.header("X-RateLimit-Limit", String(limit));
      reply.header("X-RateLimit-Remaining", String(limit));
      reply.header("X-RateLimit-Reset", String(fallbackResetEpoch));
      reply.header("X-RateLimit-Status", "degraded-redis-unavailable");
      return;
    }

    const remaining = Math.max(0, limit - count);
    const resetEpochSeconds = Math.ceil((nowMs() + pttlMs) / 1000);

    reply.header("X-RateLimit-Limit", String(limit));
    reply.header("X-RateLimit-Remaining", String(remaining));
    reply.header("X-RateLimit-Reset", String(resetEpochSeconds));

    if (count > limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil(pttlMs / 1000));
      reply.header("Retry-After", String(retryAfterSeconds));
      throw AppError.tooManyRequests(
        "RATE_LIMIT_EXCEEDED",
        `Rate limit of ${limit} requests per minute exceeded`,
        { limit, retryAfterSeconds }
      );
    }
  };
}

export interface IpRateLimitOptions extends RateLimitOptions {
  limitRpm?: number;
  keyPrefix?: string;
}

export function createIpRateLimitHook(options: IpRateLimitOptions = {}) {
  const client: RateLimitRedisClient = options.redisClient ?? (defaultRedis as unknown as Redis);
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const limit = options.limitRpm ?? 10;
  const keyPrefix = options.keyPrefix ?? "pixforge:ratelimit:ip";
  const onRedisError = options.onRedisError ?? "fail_open";
  const nowMs = options.nowMs ?? (() => Date.now());

  return async function ipRateLimitHook(
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> {
    const ip = request.ip || "unknown";
    const key = `${keyPrefix}:${ip}`;

    let count: number;
    let pttlMs: number;

    try {
      const rawResult = await client.eval(RATE_LIMIT_LUA_SCRIPT, 1, key, String(windowMs));
      if (!Array.isArray(rawResult) || rawResult.length < 2) {
        throw new Error("Unexpected Redis rate limit response");
      }
      count = Number(rawResult[0]);
      pttlMs = Math.max(0, Number(rawResult[1]));
    } catch (err) {
      request.log.warn(
        { err, ip, strategy: onRedisError },
        "Redis unavailable during IP rate limit check"
      );

      if (onRedisError === "fail_closed") {
        throw AppError.serviceUnavailable(
          "RATE_LIMIT_UNAVAILABLE",
          "Rate limiter backend is temporarily unavailable"
        );
      }

      const fallbackResetEpoch = Math.ceil((nowMs() + windowMs) / 1000);
      reply.header("X-RateLimit-Limit", String(limit));
      reply.header("X-RateLimit-Remaining", String(limit));
      reply.header("X-RateLimit-Reset", String(fallbackResetEpoch));
      reply.header("X-RateLimit-Status", "degraded-redis-unavailable");
      return;
    }

    const remaining = Math.max(0, limit - count);
    const resetEpochSeconds = Math.ceil((nowMs() + pttlMs) / 1000);

    reply.header("X-RateLimit-Limit", String(limit));
    reply.header("X-RateLimit-Remaining", String(remaining));
    reply.header("X-RateLimit-Reset", String(resetEpochSeconds));

    if (count > limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil(pttlMs / 1000));
      reply.header("Retry-After", String(retryAfterSeconds));
      throw AppError.tooManyRequests(
        "DEMO_RATE_LIMIT_EXCEEDED",
        `Too many demo session requests from this IP (limit ${limit}/min)`,
        { limit, retryAfterSeconds }
      );
    }
  };
}
