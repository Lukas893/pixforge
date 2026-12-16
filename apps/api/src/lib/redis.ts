import { Redis } from "ioredis";
import { env } from "../config/env.js";

export function createRedisClient(redisUrl: string = env.REDIS_URL): Redis {
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 2_000,
    enableReadyCheck: true,
    retryStrategy(times) {
      if (times > 3) {
        return null;
      }
      return Math.min(times * 200, 1_000);
    },
  });

  // Prevent unhandled error event crashes when Redis is offline
  client.on("error", () => {
    // Handled explicitly at call sites (rate limiter / health / workers)
  });

  return client;
}

export const redis = createRedisClient();

export async function closeRedis(client: Redis = redis): Promise<void> {
  try {
    if (client.status !== "end") {
      await client.quit();
    }
  } catch {
    client.disconnect();
  }
}
