import type { OutgoingHttpHeaders } from "node:http";
import type { FastifyInstance } from "fastify";
import {
  createApiKeyAuthHook,
  type ApiKeyAuthStore,
} from "../middlewares/apiKeyAuth.js";
import {
  createRateLimitHook,
  type RateLimitOptions,
} from "../middlewares/rateLimit.js";
import type { RealtimeEventBus } from "./eventBus.js";

export const DEFAULT_SSE_HEARTBEAT_MS = 25_000;

export interface SseFrameInput {
  event?: string;
  id?: string;
  data: unknown;
}

export function formatSseFrame(input: SseFrameInput): string {
  const lines: string[] = [];
  if (input.id) {
    lines.push(`id: ${input.id}`);
  }
  if (input.event) {
    lines.push(`event: ${input.event}`);
  }

  const serialized =
    typeof input.data === "string" ? input.data : JSON.stringify(input.data);
  for (const line of serialized.split(/\r?\n/)) {
    lines.push(`data: ${line}`);
  }

  return `${lines.join("\n")}\n\n`;
}

export function formatSseHeartbeat(comment = "ping"): string {
  return `: ${comment}\n\n`;
}

export interface RegisterSseRoutesOptions {
  eventBus: RealtimeEventBus;
  apiKeyStore?: ApiKeyAuthStore;
  rateLimit?: RateLimitOptions;
  heartbeatIntervalMs?: number;
}

export async function registerSseRoutes(
  app: FastifyInstance,
  options: RegisterSseRoutesOptions
): Promise<void> {
  const apiKeyAuth = createApiKeyAuthHook(options.apiKeyStore, undefined, {
    allowQueryParam: true,
  });
  const rateLimit = createRateLimitHook(options.rateLimit);
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_SSE_HEARTBEAT_MS;

  app.get(
    "/v1/events/stream",
    {
      preHandler: [apiKeyAuth, rateLimit],
    },
    async (request, reply) => {
      const workspaceId = request.workspaceId;

      // Preserve headers set by CORS and rateLimit middlewares before hijacking raw stream
      const headers: OutgoingHttpHeaders = {};
      for (const [key, value] of Object.entries(reply.getHeaders())) {
        if (value !== undefined) {
          headers[key] = value;
        }
      }
      headers["Content-Type"] = "text/event-stream; charset=utf-8";
      headers["Cache-Control"] = "no-cache, no-transform";
      headers["Connection"] = "keep-alive";
      headers["X-Accel-Buffering"] = "no";

      reply.hijack();
      reply.raw.writeHead(200, headers);

      const safeWrite = (chunk: string): void => {
        if (!reply.raw.destroyed && !reply.raw.writableEnded) {
          reply.raw.write(chunk);
        }
      };

      // Send immediate connected confirmation frame
      safeWrite(
        formatSseFrame({
          event: "connected",
          data: {
            workspaceId,
            timestamp: new Date().toISOString(),
          },
        })
      );

      let cleanedUp = false;
      let heartbeatTimer: NodeJS.Timeout | null = null;
      let unsubscribe: (() => Promise<void>) | null = null;

      const cleanup = (): void => {
        if (cleanedUp) return;
        cleanedUp = true;

        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }

        const unsub = unsubscribe;
        unsubscribe = null;
        if (unsub) {
          void unsub().catch((err) => {
            request.log.warn({ err, workspaceId }, "Error while unsubscribing SSE client");
          });
        }

        if (!reply.raw.destroyed && !reply.raw.writableEnded) {
          reply.raw.end();
        }
      };

      request.raw.once("close", cleanup);
      reply.raw.once("error", cleanup);

      try {
        unsubscribe = await options.eventBus.subscribe(workspaceId, (event) => {
          safeWrite(
            formatSseFrame({
              id: event.id,
              event: event.type,
              data: event,
            })
          );
        });
      } catch (err) {
        request.log.error({ err, workspaceId }, "Failed to subscribe SSE stream");
        cleanup();
        return;
      }

      if (cleanedUp) {
        // Connection closed while awaiting subscribe
        if (unsubscribe) {
          const unsub = unsubscribe;
          unsubscribe = null;
          await unsub();
        }
        return;
      }

      heartbeatTimer = setInterval(() => {
        safeWrite(formatSseHeartbeat("ping"));
      }, heartbeatIntervalMs);
      heartbeatTimer.unref?.();
    }
  );
}
