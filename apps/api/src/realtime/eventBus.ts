import { EventEmitter } from "node:events";
import { realtimeEventSchema, type RealtimeEvent } from "@pixforge/shared";
import type { Redis } from "ioredis";
import { createRedisClient } from "../lib/redis.js";

export type RealtimeEventListener = (event: RealtimeEvent) => void;
export type UnsubscribeFn = () => Promise<void>;

export function getWorkspaceEventChannel(workspaceId: string): string {
  return `pixforge:ws:${workspaceId}:events`;
}

export interface RealtimeEventBus {
  publish(event: RealtimeEvent): Promise<void>;
  subscribe(workspaceId: string, listener: RealtimeEventListener): Promise<UnsubscribeFn>;
  getActiveSubscriberCount(workspaceId?: string): number;
  close(): Promise<void>;
}

export interface RedisPubSubPublisher {
  publish(channel: string, message: string): Promise<number>;
  quit(): Promise<unknown>;
  disconnect(): void;
  status?: string;
}

export interface RedisPubSubSubscriber {
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  off?(event: "message", listener: (channel: string, message: string) => void): unknown;
  removeListener?(
    event: "message",
    listener: (channel: string, message: string) => void
  ): unknown;
  quit(): Promise<unknown>;
  disconnect(): void;
  status?: string;
}

export interface EventBusLogger {
  warn(obj: Record<string, unknown>, msg: string): void;
}

const noopLogger: EventBusLogger = {
  warn: () => {},
};

export interface CreateRealtimeEventBusOptions {
  mode?: "redis" | "memory";
  redisUrl?: string;
  pubClient?: RedisPubSubPublisher;
  subClient?: RedisPubSubSubscriber;
  logger?: EventBusLogger;
}

export function createRealtimeEventBus(
  options: CreateRealtimeEventBusOptions = {}
): RealtimeEventBus {
  const mode = options.mode ?? "redis";
  const logger = options.logger ?? noopLogger;
  const fallbackEmitter = new EventEmitter();
  fallbackEmitter.setMaxListeners(0);

  // Track listeners per channel so Redis subscribe/unsubscribe is strictly ref-counted
  const channelListeners = new Map<string, Set<RealtimeEventListener>>();
  const redisSubscribedChannels = new Set<string>();

  let pubClient: RedisPubSubPublisher | null = null;
  let subClient: RedisPubSubSubscriber | null = null;
  let ownsClients = false;

  const dispatchLocal = (channel: string, event: RealtimeEvent): void => {
    const listeners = channelListeners.get(channel);
    if (!listeners || listeners.size === 0) return;

    for (const listener of listeners) {
      try {
        listener(event);
      } catch (err) {
        logger.warn({ err, channel }, "Realtime event listener threw an error");
      }
    }
  };

  const handleRedisMessage = (channel: string, rawMessage: string): void => {
    try {
      const parsedJson: unknown = JSON.parse(rawMessage);
      const validated = realtimeEventSchema.safeParse(parsedJson);
      if (!validated.success) {
        logger.warn({ channel }, "Ignored malformed realtime event from Redis Pub/Sub");
        return;
      }
      dispatchLocal(channel, validated.data);
    } catch (err) {
      logger.warn({ err, channel }, "Failed to parse Redis Pub/Sub message");
    }
  };

  if (mode === "redis") {
    if (options.pubClient && options.subClient) {
      pubClient = options.pubClient;
      subClient = options.subClient;
    } else {
      const pub: Redis = createRedisClient(options.redisUrl);
      const sub: Redis = createRedisClient(options.redisUrl);
      pubClient = pub;
      subClient = sub;
      ownsClients = true;
    }

    subClient.on("message", handleRedisMessage);
  }

  return {
    async publish(event: RealtimeEvent): Promise<void> {
      const validated = realtimeEventSchema.parse(event);
      const channel = getWorkspaceEventChannel(validated.workspaceId);

      if (mode === "memory" || !pubClient) {
        fallbackEmitter.emit(channel, validated);
        dispatchLocal(channel, validated);
        return;
      }

      try {
        await pubClient.publish(channel, JSON.stringify(validated));
      } catch (err) {
        logger.warn(
          { err, channel, eventType: validated.type },
          "Redis Pub/Sub publish failed; falling back to in-memory event dispatch"
        );
        fallbackEmitter.emit(channel, validated);
        dispatchLocal(channel, validated);
      }
    },

    async subscribe(
      workspaceId: string,
      listener: RealtimeEventListener
    ): Promise<UnsubscribeFn> {
      const channel = getWorkspaceEventChannel(workspaceId);
      let listeners = channelListeners.get(channel);
      const isFirstSubscriber = !listeners || listeners.size === 0;

      if (!listeners) {
        listeners = new Set();
        channelListeners.set(channel, listeners);
      }
      listeners.add(listener);

      if (mode === "redis" && subClient && isFirstSubscriber) {
        try {
          await subClient.subscribe(channel);
          redisSubscribedChannels.add(channel);
        } catch (err) {
          logger.warn(
            { err, channel },
            "Redis Pub/Sub subscribe failed; using in-memory listener fallback"
          );
        }
      }

      let unsubscribed = false;

      return async function unsubscribe(): Promise<void> {
        if (unsubscribed) return;
        unsubscribed = true;

        const current = channelListeners.get(channel);
        if (!current) return;

        current.delete(listener);
        if (current.size === 0) {
          channelListeners.delete(channel);
          if (mode === "redis" && subClient && redisSubscribedChannels.has(channel)) {
            redisSubscribedChannels.delete(channel);
            try {
              await subClient.unsubscribe(channel);
            } catch (err) {
              logger.warn({ err, channel }, "Redis Pub/Sub unsubscribe failed during cleanup");
            }
          }
        }
      };
    },

    getActiveSubscriberCount(workspaceId?: string): number {
      if (workspaceId) {
        return channelListeners.get(getWorkspaceEventChannel(workspaceId))?.size ?? 0;
      }
      let total = 0;
      for (const set of channelListeners.values()) {
        total += set.size;
      }
      return total;
    },

    async close(): Promise<void> {
      channelListeners.clear();
      fallbackEmitter.removeAllListeners();

      if (subClient) {
        if (subClient.off) {
          subClient.off("message", handleRedisMessage);
        } else if (subClient.removeListener) {
          subClient.removeListener("message", handleRedisMessage);
        }

        for (const channel of redisSubscribedChannels) {
          try {
            await subClient.unsubscribe(channel);
          } catch {
            // Ignore shutdown errors
          }
        }
        redisSubscribedChannels.clear();
      }

      if (ownsClients) {
        const closeClient = async (client: RedisPubSubPublisher | RedisPubSubSubscriber | null) => {
          if (!client) return;
          try {
            if (client.status !== "end") {
              await client.quit();
            }
          } catch {
            client.disconnect();
          }
        };

        await Promise.allSettled([closeClient(subClient), closeClient(pubClient)]);
      }
    },
  };
}

export function createInMemoryEventBus(): RealtimeEventBus {
  return createRealtimeEventBus({ mode: "memory" });
}
