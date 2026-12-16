import cors from "@fastify/cors";
import Fastify, { type FastifyInstance } from "fastify";
import {
  createApiKeyAuthHook,
  type ApiKeyAuthStore,
} from "./middlewares/apiKeyAuth.js";
import type { IdempotencyStore } from "./middlewares/idempotency.js";
import {
  createRateLimitHook,
  type IpRateLimitOptions,
  type RateLimitOptions,
} from "./middlewares/rateLimit.js";
import { registerChargesRoutes } from "./modules/charges/charges.routes.js";
import type { ChargesService } from "./modules/charges/charges.service.js";
import { registerDemoRoutes } from "./modules/demo/demo.routes.js";
import type { DemoService } from "./modules/demo/demo.service.js";
import { registerWebhooksRoutes } from "./modules/webhooks/webhooks.routes.js";
import type { WebhooksService } from "./modules/webhooks/webhooks.service.js";
import { openApiSpec } from "./openapi/spec.js";
import {
  createInMemoryEventBus,
  type RealtimeEventBus,
} from "./realtime/eventBus.js";
import { registerSseRoutes } from "./realtime/sse.routes.js";
import { registerErrorHandlers } from "./shared/errors.js";
import type { WebhookJobEnqueuer } from "./workers/webhook.queue.js";

export interface BuildAppOptions {
  webOrigin?: string;
  logger?: boolean | Record<string, unknown>;
  apiKeyStore?: ApiKeyAuthStore;
  rateLimit?: RateLimitOptions;
  demoRateLimit?: IpRateLimitOptions;
  idempotencyStore?: IdempotencyStore;
  chargesService?: ChargesService;
  webhooksService?: WebhooksService;
  demoService?: DemoService;
  webhookEnqueuer?: WebhookJobEnqueuer;
  eventBus?: RealtimeEventBus;
  sseHeartbeatMs?: number;
  requireIdempotencyKey?: boolean;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
  });

  const eventBus = options.eventBus ?? createInMemoryEventBus();

  await app.register(cors, {
    origin: options.webOrigin ?? "http://localhost:3000",
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
    exposedHeaders: [
      "Idempotency-Replayed",
      "X-RateLimit-Limit",
      "X-RateLimit-Remaining",
      "X-RateLimit-Reset",
      "Retry-After",
    ],
  });

  registerErrorHandlers(app);

  app.get("/health", async () => {
    return {
      status: "ok" as const,
      timestamp: new Date().toISOString(),
    };
  });

  app.get("/openapi.json", async () => {
    return openApiSpec;
  });

  // Public zero-friction demo session provisioning (protected by IP rate limiting)
  await registerDemoRoutes(app, {
    demoService: options.demoService,
    ipRateLimit: options.demoRateLimit ?? options.rateLimit,
  });

  // SSE live events stream (supports Bearer header OR ?apiKey= for browser EventSource)
  await registerSseRoutes(app, {
    eventBus,
    apiKeyStore: options.apiKeyStore,
    rateLimit: options.rateLimit,
    heartbeatIntervalMs: options.sseHeartbeatMs,
  });

  // Standard Bearer-authenticated REST routes
  await app.register(async function authenticatedRoutes(instance) {
    const apiKeyAuth = createApiKeyAuthHook(options.apiKeyStore);
    const rateLimit = createRateLimitHook(options.rateLimit);

    instance.addHook("preHandler", apiKeyAuth);
    instance.addHook("preHandler", rateLimit);

    await registerChargesRoutes(instance, {
      chargesService: options.chargesService,
      idempotencyStore: options.idempotencyStore,
      eventBus,
      requireIdempotencyKey: options.requireIdempotencyKey,
    });

    await registerWebhooksRoutes(instance, {
      webhooksService: options.webhooksService,
      webhookEnqueuer: options.webhookEnqueuer,
    });
  });

  return app;
}
