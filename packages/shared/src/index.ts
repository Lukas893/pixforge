import { z } from "zod";

export const CHARGE_STATUSES = ["PENDING", "PAID", "EXPIRED", "FAILED"] as const;
export const chargeStatusSchema = z.enum(CHARGE_STATUSES);
export type ChargeStatus = z.infer<typeof chargeStatusSchema>;

export const WEBHOOK_SIMULATE_MODES = ["NONE", "TIMEOUT", "HTTP_500", "FLAKY"] as const;
export const webhookSimulateModeSchema = z.enum(WEBHOOK_SIMULATE_MODES);
export type WebhookSimulateMode = z.infer<typeof webhookSimulateModeSchema>;

export const WEBHOOK_DELIVERY_STATUSES = [
  "PENDING",
  "DELIVERED",
  "FAILED",
  "DEAD_LETTER",
] as const;
export const webhookDeliveryStatusSchema = z.enum(WEBHOOK_DELIVERY_STATUSES);
export type WebhookDeliveryStatus = z.infer<typeof webhookDeliveryStatusSchema>;

export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  timestamp: z.string().datetime(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const createChargeSchema = z.object({
  amountCents: z
    .number()
    .int("amountCents must be an integer")
    .positive("amountCents must be greater than zero")
    .max(1_000_000_000, "amountCents exceeds maximum allowed value"),
  description: z.string().trim().min(1).max(255).optional(),
  externalId: z.string().trim().min(1).max(255).optional(),
  expiresInSeconds: z
    .number()
    .int("expiresInSeconds must be an integer")
    .min(60, "expiresInSeconds must be at least 60 seconds")
    .max(86_400, "expiresInSeconds must be at most 86400 seconds (24h)")
    .default(1800),
  metadata: z.record(z.string(), z.unknown()).default({}),
});
export type CreateChargeInput = z.infer<typeof createChargeSchema>;

export const listChargesQuerySchema = z.object({
  status: chargeStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListChargesQuery = z.infer<typeof listChargesQuerySchema>;

export const chargeResponseSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  externalId: z.string().nullable(),
  amountCents: z.number().int().positive(),
  status: chargeStatusSchema,
  description: z.string().nullable(),
  pixEmvPayload: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  expiresAt: z.string().datetime(),
  paidAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ChargeResponse = z.infer<typeof chargeResponseSchema>;

export const listChargesResponseSchema = z.object({
  data: z.array(chargeResponseSchema),
  pagination: z.object({
    limit: z.number().int().min(1),
    offset: z.number().int().min(0),
    count: z.number().int().min(0),
  }),
});
export type ListChargesResponse = z.infer<typeof listChargesResponseSchema>;

export const createWebhookEndpointSchema = z.object({
  url: z.string().trim().url("url must be a valid URL").max(2048),
  isActive: z.boolean().default(true),
  simulateMode: webhookSimulateModeSchema.default("NONE"),
});
export type CreateWebhookEndpointInput = z.infer<typeof createWebhookEndpointSchema>;

export const updateWebhookEndpointSchema = z
  .object({
    isActive: z.boolean().optional(),
    simulateMode: webhookSimulateModeSchema.optional(),
  })
  .refine(
    (data) => data.isActive !== undefined || data.simulateMode !== undefined,
    "At least one of isActive or simulateMode must be provided"
  );
export type UpdateWebhookEndpointInput = z.infer<typeof updateWebhookEndpointSchema>;

export const webhookEndpointResponseSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  url: z.string(),
  isActive: z.boolean(),
  isInternalDemo: z.boolean(),
  simulateMode: webhookSimulateModeSchema,
  createdAt: z.string().datetime(),
});
export type WebhookEndpointResponse = z.infer<typeof webhookEndpointResponseSchema>;

export const createWebhookEndpointResponseSchema = webhookEndpointResponseSchema.extend({
  secret: z.string(),
});
export type CreateWebhookEndpointResponse = z.infer<
  typeof createWebhookEndpointResponseSchema
>;

export const listWebhookDeliveriesQuerySchema = z.object({
  status: webhookDeliveryStatusSchema.optional(),
  endpointId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListWebhookDeliveriesQuery = z.infer<typeof listWebhookDeliveriesQuerySchema>;

export const webhookAttemptResponseSchema = z.object({
  id: z.string().uuid(),
  deliveryId: z.string().uuid(),
  attemptNumber: z.number().int().positive(),
  httpStatus: z.number().int().nullable(),
  latencyMs: z.number().int().nullable(),
  requestHeaders: z.record(z.string(), z.string()),
  responseBody: z.string().nullable(),
  errorMessage: z.string().nullable(),
  isManualReplay: z.boolean(),
  startedAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable(),
});
export type WebhookAttemptResponse = z.infer<typeof webhookAttemptResponseSchema>;

export const webhookDeliveryResponseSchema = z.object({
  id: z.string().uuid(),
  eventId: z.string().uuid(),
  eventType: z.string(),
  endpointId: z.string().uuid(),
  endpointUrl: z.string(),
  status: webhookDeliveryStatusSchema,
  attemptsCount: z.number().int().min(0),
  nextRetryAt: z.string().datetime().nullable(),
  lastAttemptAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type WebhookDeliveryResponse = z.infer<typeof webhookDeliveryResponseSchema>;

export const webhookDeliveryDetailResponseSchema = webhookDeliveryResponseSchema.extend({
  payload: z.record(z.string(), z.unknown()),
  attempts: z.array(webhookAttemptResponseSchema),
});
export type WebhookDeliveryDetailResponse = z.infer<
  typeof webhookDeliveryDetailResponseSchema
>;

export const listWebhookDeliveriesResponseSchema = z.object({
  data: z.array(webhookDeliveryResponseSchema),
  pagination: z.object({
    limit: z.number().int().min(1),
    offset: z.number().int().min(0),
    count: z.number().int().min(0),
  }),
});
export type ListWebhookDeliveriesResponse = z.infer<
  typeof listWebhookDeliveriesResponseSchema
>;

export const replayWebhookDeliveryResponseSchema = z.object({
  deliveryId: z.string().uuid(),
  queued: z.boolean(),
  jobId: z.string(),
});
export type ReplayWebhookDeliveryResponse = z.infer<
  typeof replayWebhookDeliveryResponseSchema
>;

export const REALTIME_EVENT_TYPES = [
  "charge.created",
  "charge.paid",
  "charge.expired",
  "webhook.attempt",
  "webhook.delivered",
  "webhook.failed",
  "webhook.dead_letter",
] as const;
export const realtimeEventTypeSchema = z.enum(REALTIME_EVENT_TYPES);
export type RealtimeEventType = z.infer<typeof realtimeEventTypeSchema>;

const realtimeEventBaseSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  timestamp: z.string().datetime(),
});

export const realtimeChargeEventSchema = realtimeEventBaseSchema.extend({
  type: z.enum(["charge.created", "charge.paid", "charge.expired"]),
  data: z.object({
    charge: chargeResponseSchema,
  }),
});

export const realtimeWebhookAttemptEventSchema = realtimeEventBaseSchema.extend({
  type: z.literal("webhook.attempt"),
  data: z.object({
    deliveryId: z.string().uuid(),
    endpointId: z.string().uuid(),
    eventId: z.string().uuid(),
    eventType: z.string(),
    attemptNumber: z.number().int().positive(),
    httpStatus: z.number().int().nullable(),
    latencyMs: z.number().int().nullable(),
    errorMessage: z.string().nullable(),
    isManualReplay: z.boolean(),
  }),
});

export const realtimeWebhookStatusEventSchema = realtimeEventBaseSchema.extend({
  type: z.enum(["webhook.delivered", "webhook.failed", "webhook.dead_letter"]),
  data: z.object({
    deliveryId: z.string().uuid(),
    endpointId: z.string().uuid(),
    eventId: z.string().uuid(),
    eventType: z.string(),
    status: webhookDeliveryStatusSchema,
    attemptsCount: z.number().int().min(0),
    nextRetryAt: z.string().datetime().nullable(),
  }),
});

export const realtimeEventSchema = z.discriminatedUnion("type", [
  realtimeChargeEventSchema,
  realtimeWebhookAttemptEventSchema,
  realtimeWebhookStatusEventSchema,
]);
export type RealtimeEvent = z.infer<typeof realtimeEventSchema>;

export const demoSessionResponseSchema = z.object({
  workspaceId: z.string().uuid(),
  apiKey: z.string().startsWith("sk_test_"),
  expiresAt: z.string().datetime(),
  endpoint: z.object({
    id: z.string().uuid(),
    url: z.string().url(),
    simulateMode: webhookSimulateModeSchema,
    secret: z.string().startsWith("whsec_"),
  }),
});
export type DemoSessionResponse = z.infer<typeof demoSessionResponseSchema>;

export const apiErrorBodySchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiErrorBody = z.infer<typeof apiErrorBodySchema>;
