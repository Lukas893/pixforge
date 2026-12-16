export const openApiSpec = {
  openapi: "3.1.0",
  info: {
    title: "PixForge API",
    version: "1.0.0",
    summary: "Simulated Pix & Resilient Webhook Workbench API (Non-BCB Sandbox)",
    description:
      "REST and SSE API for simulating Pix charges (strictly non-BCB / educational sandbox), transactional outbox delivery, HMAC-SHA256 signed webhooks, SSRF protection, and zero-friction demo workspaces.",
  },
  servers: [
    {
      url: "http://127.0.0.1:3333",
      description: "Local development server",
    },
  ],
  tags: [
    { name: "System", description: "Health check and OpenAPI schema discovery" },
    { name: "Demo", description: "Zero-friction ephemeral demo workspace provisioning" },
    { name: "Charges", description: "Simulated Pix charges (non-BCB) and sandbox payment trigger" },
    { name: "Webhooks", description: "Webhook endpoints, deliveries, attempts audit, and manual replay" },
    { name: "Realtime", description: "Server-Sent Events (SSE) live stream backed by Redis Pub/Sub" },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "sk_test_...",
        description: "Workspace API Key prefixed with sk_test_ (validated via SHA-256 hash).",
      },
      sseApiKeyQuery: {
        type: "apiKey",
        in: "query",
        name: "apiKey",
        description:
          "Optional query parameter supported exclusively on GET /v1/events/stream for browser EventSource compatibility.",
      },
    },
    headers: {
      "X-RateLimit-Limit": {
        description: "Maximum requests allowed in the current 60s window.",
        schema: { type: "integer" },
      },
      "X-RateLimit-Remaining": {
        description: "Remaining requests in the current window.",
        schema: { type: "integer" },
      },
      "X-RateLimit-Reset": {
        description: "Unix epoch timestamp (seconds) when the current rate limit window resets.",
        schema: { type: "integer" },
      },
      "Idempotency-Replayed": {
        description: "Set to 'true' when returning a cached response for a previously completed Idempotency-Key.",
        schema: { type: "string", enum: ["true"] },
      },
      "X-PixForge-Timestamp": {
        description: "Unix epoch timestamp (seconds) sent on outbound webhook deliveries.",
        schema: { type: "string" },
      },
      "X-PixForge-Signature": {
        description:
          "Outbound webhook HMAC-SHA256 signature header in the format t=<timestamp>,v1=<hex_hmac_sha256> over '<timestamp>.<rawBody>'.",
        schema: { type: "string", example: "t=1797450000,v1=9a1b2c..." },
      },
    },
    schemas: {
      ApiError: {
        type: "object",
        required: ["error"],
        properties: {
          error: {
            type: "object",
            required: ["code", "message"],
            properties: {
              code: {
                type: "string",
                example: "VALIDATION_ERROR",
              },
              message: { type: "string" },
              details: { description: "Optional structured validation or conflict details" },
            },
          },
        },
      },
      HealthResponse: {
        type: "object",
        required: ["status", "timestamp"],
        properties: {
          status: { type: "string", enum: ["ok"] },
          timestamp: { type: "string", format: "date-time" },
        },
      },
      DemoSessionResponse: {
        type: "object",
        required: ["workspaceId", "apiKey", "expiresAt", "endpoint"],
        properties: {
          workspaceId: { type: "string", format: "uuid" },
          apiKey: { type: "string", example: "sk_test_..." },
          expiresAt: { type: "string", format: "date-time" },
          endpoint: {
            type: "object",
            required: ["id", "url", "simulateMode", "secret"],
            properties: {
              id: { type: "string", format: "uuid" },
              url: { type: "string", format: "uri" },
              simulateMode: { type: "string", enum: ["NONE", "TIMEOUT", "HTTP_500", "FLAKY"] },
              secret: { type: "string", example: "whsec_..." },
            },
          },
        },
      },
      CreateChargeInput: {
        type: "object",
        required: ["amountCents"],
        properties: {
          amountCents: { type: "integer", minimum: 1, maximum: 1000000000, example: 4990 },
          description: { type: "string", maxLength: 255, example: "Assinatura Pro" },
          externalId: { type: "string", maxLength: 255, example: "order_1024" },
          expiresInSeconds: { type: "integer", minimum: 60, maximum: 86400, default: 1800 },
          metadata: { type: "object", additionalProperties: true, default: {} },
        },
      },
      ChargeResponse: {
        type: "object",
        required: [
          "id",
          "workspaceId",
          "externalId",
          "amountCents",
          "status",
          "description",
          "pixEmvPayload",
          "metadata",
          "expiresAt",
          "paidAt",
          "createdAt",
          "updatedAt",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          workspaceId: { type: "string", format: "uuid" },
          externalId: { type: ["string", "null"] },
          amountCents: { type: "integer", minimum: 1 },
          status: { type: "string", enum: ["PENDING", "PAID", "EXPIRED", "FAILED"] },
          description: { type: ["string", "null"] },
          pixEmvPayload: {
            type: "string",
            description: "Simulated non-BCB EMV payload containing pixforge.simulated.non-bcb and CRC-16.",
          },
          metadata: { type: "object", additionalProperties: true },
          expiresAt: { type: "string", format: "date-time" },
          paidAt: { type: ["string", "null"], format: "date-time" },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
        },
      },
      CreateWebhookEndpointInput: {
        type: "object",
        required: ["url"],
        properties: {
          url: { type: "string", format: "uri", maxLength: 2048 },
          isActive: { type: "boolean", default: true },
          simulateMode: {
            type: "string",
            enum: ["NONE", "TIMEOUT", "HTTP_500", "FLAKY"],
            default: "NONE",
          },
        },
      },
      UpdateWebhookEndpointInput: {
        type: "object",
        properties: {
          isActive: { type: "boolean" },
          simulateMode: { type: "string", enum: ["NONE", "TIMEOUT", "HTTP_500", "FLAKY"] },
        },
      },
      WebhookEndpointResponse: {
        type: "object",
        required: [
          "id",
          "workspaceId",
          "url",
          "isActive",
          "isInternalDemo",
          "simulateMode",
          "createdAt",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          workspaceId: { type: "string", format: "uuid" },
          url: { type: "string" },
          isActive: { type: "boolean" },
          isInternalDemo: { type: "boolean" },
          simulateMode: { type: "string", enum: ["NONE", "TIMEOUT", "HTTP_500", "FLAKY"] },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      WebhookAttemptResponse: {
        type: "object",
        required: [
          "id",
          "deliveryId",
          "attemptNumber",
          "httpStatus",
          "latencyMs",
          "requestHeaders",
          "responseBody",
          "errorMessage",
          "isManualReplay",
          "startedAt",
          "completedAt",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          deliveryId: { type: "string", format: "uuid" },
          attemptNumber: { type: "integer", minimum: 1 },
          httpStatus: { type: ["integer", "null"] },
          latencyMs: { type: ["integer", "null"] },
          requestHeaders: { type: "object", additionalProperties: { type: "string" } },
          responseBody: { type: ["string", "null"] },
          errorMessage: { type: ["string", "null"] },
          isManualReplay: { type: "boolean" },
          startedAt: { type: "string", format: "date-time" },
          completedAt: { type: ["string", "null"], format: "date-time" },
        },
      },
      WebhookDeliveryResponse: {
        type: "object",
        required: [
          "id",
          "eventId",
          "eventType",
          "endpointId",
          "endpointUrl",
          "status",
          "attemptsCount",
          "nextRetryAt",
          "lastAttemptAt",
          "createdAt",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          eventId: { type: "string", format: "uuid" },
          eventType: { type: "string" },
          endpointId: { type: "string", format: "uuid" },
          endpointUrl: { type: "string" },
          status: { type: "string", enum: ["PENDING", "DELIVERED", "FAILED", "DEAD_LETTER"] },
          attemptsCount: { type: "integer", minimum: 0 },
          nextRetryAt: { type: ["string", "null"], format: "date-time" },
          lastAttemptAt: { type: ["string", "null"], format: "date-time" },
          createdAt: { type: "string", format: "date-time" },
        },
      },
    },
    responses: {
      BadRequest: {
        description: "Validation error or SSRF blocked URL",
        content: { "application/json": { schema: { $ref: "#/components/schemas/ApiError" } } },
      },
      Unauthorized: {
        description: "Missing, malformed, revoked API key or expired workspace",
        content: { "application/json": { schema: { $ref: "#/components/schemas/ApiError" } } },
      },
      NotFound: {
        description: "Resource not found within workspace scope",
        content: { "application/json": { schema: { $ref: "#/components/schemas/ApiError" } } },
      },
      Conflict: {
        description: "Idempotency conflict, concurrent lock in progress, or invalid charge state transition",
        content: { "application/json": { schema: { $ref: "#/components/schemas/ApiError" } } },
      },
      TooManyRequests: {
        description: "Rate limit exceeded",
        headers: {
          "Retry-After": { schema: { type: "integer" } },
          "X-RateLimit-Limit": { $ref: "#/components/headers/X-RateLimit-Limit" },
          "X-RateLimit-Remaining": { $ref: "#/components/headers/X-RateLimit-Remaining" },
          "X-RateLimit-Reset": { $ref: "#/components/headers/X-RateLimit-Reset" },
        },
        content: { "application/json": { schema: { $ref: "#/components/schemas/ApiError" } } },
      },
    },
  },
  paths: {
    "/health": {
      get: {
        tags: ["System"],
        summary: "API health check",
        responses: {
          "200": {
            description: "Healthy",
            content: { "application/json": { schema: { $ref: "#/components/schemas/HealthResponse" } } },
          },
        },
      },
    },
    "/openapi.json": {
      get: {
        tags: ["System"],
        summary: "OpenAPI 3.1 JSON specification",
        responses: {
          "200": { description: "OpenAPI 3.1 document" },
        },
      },
    },
    "/v1/demo/session": {
      post: {
        tags: ["Demo"],
        summary: "Provision ephemeral zero-friction demo session (+24h)",
        description:
          "Atomically creates a demo workspace, SHA-256 hashed sk_test_ API key, and AES-256-GCM encrypted internal demo webhook endpoint. Protected by IP rate limiting (10 req/min).",
        responses: {
          "201": {
            description: "Demo session created",
            headers: {
              "X-RateLimit-Limit": { $ref: "#/components/headers/X-RateLimit-Limit" },
              "X-RateLimit-Remaining": { $ref: "#/components/headers/X-RateLimit-Remaining" },
              "X-RateLimit-Reset": { $ref: "#/components/headers/X-RateLimit-Reset" },
            },
            content: { "application/json": { schema: { $ref: "#/components/schemas/DemoSessionResponse" } } },
          },
          "429": { $ref: "#/components/responses/TooManyRequests" },
        },
      },
    },
    "/v1/charges": {
      post: {
        tags: ["Charges"],
        summary: "Create a simulated Pix charge (transactional outbox)",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "Idempotency-Key",
            in: "header",
            required: false,
            schema: { type: "string", minLength: 1, maxLength: 255 },
            description:
              "Optional idempotency key. Replaying the same key + canonical payload returns the original response with Idempotency-Replayed: true; reusing with a different payload returns 409.",
          },
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/CreateChargeInput" } } },
        },
        responses: {
          "201": {
            description: "Charge created and charge.created event enqueued via outbox",
            headers: {
              "Idempotency-Replayed": { $ref: "#/components/headers/Idempotency-Replayed" },
              "X-RateLimit-Limit": { $ref: "#/components/headers/X-RateLimit-Limit" },
              "X-RateLimit-Remaining": { $ref: "#/components/headers/X-RateLimit-Remaining" },
              "X-RateLimit-Reset": { $ref: "#/components/headers/X-RateLimit-Reset" },
            },
            content: { "application/json": { schema: { $ref: "#/components/schemas/ChargeResponse" } } },
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "409": { $ref: "#/components/responses/Conflict" },
          "429": { $ref: "#/components/responses/TooManyRequests" },
        },
      },
      get: {
        tags: ["Charges"],
        summary: "List workspace charges",
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: "status", in: "query", schema: { type: "string", enum: ["PENDING", "PAID", "EXPIRED", "FAILED"] } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
          { name: "offset", in: "query", schema: { type: "integer", minimum: 0, default: 0 } },
        ],
        responses: {
          "200": { description: "Paginated charges list" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "429": { $ref: "#/components/responses/TooManyRequests" },
        },
      },
    },
    "/v1/charges/{id}": {
      get: {
        tags: ["Charges"],
        summary: "Get charge details",
        security: [{ bearerAuth: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          "200": {
            description: "Charge detail",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ChargeResponse" } } },
          },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },
    "/v1/sandbox/charges/{id}/pay": {
      post: {
        tags: ["Charges"],
        summary: "Simulate payment for a PENDING charge (SELECT ... FOR UPDATE)",
        security: [{ bearerAuth: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          "200": {
            description: "Charge transitioned to PAID and charge.paid outbox event recorded",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ChargeResponse" } } },
          },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "404": { $ref: "#/components/responses/NotFound" },
          "409": { $ref: "#/components/responses/Conflict" },
        },
      },
    },
    "/v1/webhooks/endpoints": {
      get: {
        tags: ["Webhooks"],
        summary: "List workspace webhook endpoints (secrets redacted)",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": { description: "List of webhook endpoints" },
          "401": { $ref: "#/components/responses/Unauthorized" },
        },
      },
      post: {
        tags: ["Webhooks"],
        summary: "Register webhook endpoint (SSRF validated, secret returned once)",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/CreateWebhookEndpointInput" } },
          },
        },
        responses: {
          "201": { description: "Endpoint created with one-time plaintext whsec_ secret" },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
        },
      },
    },
    "/v1/webhooks/endpoints/{id}": {
      patch: {
        tags: ["Webhooks"],
        summary: "Update endpoint active status or failure simulation mode",
        security: [{ bearerAuth: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/UpdateWebhookEndpointInput" } },
          },
        },
        responses: {
          "200": {
            description: "Updated endpoint",
            content: { "application/json": { schema: { $ref: "#/components/schemas/WebhookEndpointResponse" } } },
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },
    "/v1/webhooks/deliveries": {
      get: {
        tags: ["Webhooks"],
        summary: "List webhook deliveries for workspace",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "status",
            in: "query",
            schema: { type: "string", enum: ["PENDING", "DELIVERED", "FAILED", "DEAD_LETTER"] },
          },
          { name: "endpointId", in: "query", schema: { type: "string", format: "uuid" } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
          { name: "offset", in: "query", schema: { type: "integer", minimum: 0, default: 0 } },
        ],
        responses: {
          "200": { description: "Paginated deliveries list" },
          "401": { $ref: "#/components/responses/Unauthorized" },
        },
      },
    },
    "/v1/webhooks/deliveries/{id}": {
      get: {
        tags: ["Webhooks"],
        summary: "Get webhook delivery details including ordered webhook_attempts",
        security: [{ bearerAuth: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          "200": { description: "Delivery detail and ordered attempt trace" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },
    "/v1/webhooks/deliveries/{id}/replay": {
      post: {
        tags: ["Webhooks"],
        summary: "Enqueue manual webhook delivery replay preserving attempt history",
        security: [{ bearerAuth: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          "202": { description: "Replay job accepted" },
          "404": { $ref: "#/components/responses/NotFound" },
          "503": { description: "Webhook queue unavailable" },
        },
      },
    },
    "/v1/events/stream": {
      get: {
        tags: ["Realtime"],
        summary: "Server-Sent Events (SSE) real-time workspace event stream",
        description:
          "Streams connected frame, periodic ': ping' heartbeats every 25s, and workspace-isolated domain events (charge.created, charge.paid, charge.expired, webhook.attempt, webhook.delivered, webhook.failed, webhook.dead_letter).",
        security: [{ bearerAuth: [] }, { sseApiKeyQuery: [] }],
        responses: {
          "200": {
            description: "Live text/event-stream",
            content: { "text/event-stream": { schema: { type: "string" } } },
          },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "429": { $ref: "#/components/responses/TooManyRequests" },
        },
      },
    },
  },
} as const;
