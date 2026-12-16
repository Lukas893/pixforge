import { relations, sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const CHARGE_STATUSES = ["PENDING", "PAID", "EXPIRED", "FAILED"] as const;
export type ChargeStatus = (typeof CHARGE_STATUSES)[number];

export const IDEMPOTENCY_STATUSES = ["PROCESSING", "COMPLETED"] as const;
export type IdempotencyStatus = (typeof IDEMPOTENCY_STATUSES)[number];

export const OUTBOX_STATUSES = ["PENDING", "PUBLISHED", "FAILED"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const WEBHOOK_SIMULATE_MODES = ["NONE", "TIMEOUT", "HTTP_500", "FLAKY"] as const;
export type WebhookSimulateMode = (typeof WEBHOOK_SIMULATE_MODES)[number];

export const WEBHOOK_DELIVERY_STATUSES = [
  "PENDING",
  "DELIVERED",
  "FAILED",
  "DEAD_LETTER",
] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

// 1. workspaces
export const workspaces = pgTable("workspaces", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  isDemo: boolean("is_demo").notNull().default(false),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// 2. api_keys
export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyPrefix: varchar("key_prefix", { length: 32 }).notNull(),
    keyHash: varchar("key_hash", { length: 64 }).notNull().unique(),
    rateLimitRpm: integer("rate_limit_rpm").notNull().default(120),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_api_keys_workspace_id").on(table.workspaceId),
    check("api_keys_rate_limit_rpm_positive", sql`rate_limit_rpm > 0`),
  ]
);

// 3. charges
export const charges = pgTable(
  "charges",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    externalId: varchar("external_id", { length: 255 }),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    status: varchar("status", { length: 16 })
      .$type<ChargeStatus>()
      .notNull()
      .default("PENDING"),
    description: text("description"),
    pixEmvPayload: text("pix_emv_payload").notNull(),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("charges_amount_cents_positive", sql`amount_cents > 0`),
    check(
      "charges_status_check",
      sql`status IN ('PENDING', 'PAID', 'EXPIRED', 'FAILED')`
    ),
    index("idx_charges_workspace_status_created_at").on(
      table.workspaceId,
      table.status,
      table.createdAt.desc()
    ),
    index("idx_charges_pending_expires_at")
      .on(table.expiresAt)
      .where(sql`status = 'PENDING'`),
  ]
);

// 4. idempotency_keys
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    key: varchar("key", { length: 255 }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    responseStatus: integer("response_status"),
    responseBody: jsonb("response_body").$type<Record<string, unknown> | null>(),
    status: varchar("status", { length: 16 })
      .$type<IdempotencyStatus>()
      .notNull()
      .default("PROCESSING"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("uq_idempotency_keys_workspace_key").on(table.workspaceId, table.key),
    check(
      "idempotency_keys_status_check",
      sql`status IN ('PROCESSING', 'COMPLETED')`
    ),
  ]
);

// 5. charge_events
export const chargeEvents = pgTable(
  "charge_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    chargeId: uuid("charge_id")
      .notNull()
      .references(() => charges.id, { onDelete: "cascade" }),
    type: varchar("type", { length: 64 }).notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_charge_events_charge_created_at").on(
      table.chargeId,
      table.createdAt.desc()
    ),
  ]
);

// 6. outbox_events
export const outboxEvents = pgTable(
  "outbox_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    aggregateId: uuid("aggregate_id").notNull(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => chargeEvents.id, { onDelete: "cascade" }),
    topic: varchar("topic", { length: 128 }).notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: varchar("status", { length: 16 })
      .$type<OutboxStatus>()
      .notNull()
      .default("PENDING"),
    retryCount: integer("retry_count").notNull().default(0),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: varchar("locked_by", { length: 128 }),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }).notNull().defaultNow(),
    lastError: text("last_error"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "outbox_events_status_check",
      sql`status IN ('PENDING', 'PUBLISHED', 'FAILED')`
    ),
    check("outbox_events_retry_count_non_negative", sql`retry_count >= 0`),
    index("idx_outbox_events_retryable")
      .on(table.status, table.nextRetryAt)
      .where(sql`status IN ('PENDING', 'FAILED')`),
  ]
);

// 7. webhook_endpoints
export const webhookEndpoints = pgTable(
  "webhook_endpoints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    secretEncrypted: text("secret_encrypted").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    isInternalDemo: boolean("is_internal_demo").notNull().default(false),
    simulateMode: varchar("simulate_mode", { length: 16 })
      .$type<WebhookSimulateMode>()
      .notNull()
      .default("NONE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_webhook_endpoints_workspace_id").on(table.workspaceId),
    check(
      "webhook_endpoints_simulate_mode_check",
      sql`simulate_mode IN ('NONE', 'TIMEOUT', 'HTTP_500', 'FLAKY')`
    ),
  ]
);

// 8. webhook_deliveries
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => chargeEvents.id, { onDelete: "cascade" }),
    endpointId: uuid("endpoint_id")
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: "cascade" }),
    status: varchar("status", { length: 16 })
      .$type<WebhookDeliveryStatus>()
      .notNull()
      .default("PENDING"),
    attemptsCount: integer("attempts_count").notNull().default(0),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("uq_webhook_deliveries_event_endpoint").on(table.eventId, table.endpointId),
    check(
      "webhook_deliveries_status_check",
      sql`status IN ('PENDING', 'DELIVERED', 'FAILED', 'DEAD_LETTER')`
    ),
    check(
      "webhook_deliveries_attempts_count_non_negative",
      sql`attempts_count >= 0`
    ),
    index("idx_webhook_deliveries_endpoint_created_at").on(
      table.endpointId,
      table.createdAt.desc()
    ),
    index("idx_webhook_deliveries_failed_retry")
      .on(table.status, table.nextRetryAt)
      .where(sql`status = 'FAILED'`),
  ]
);

// 9. webhook_attempts
export const webhookAttempts = pgTable(
  "webhook_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    deliveryId: uuid("delivery_id")
      .notNull()
      .references(() => webhookDeliveries.id, { onDelete: "cascade" }),
    attemptNumber: integer("attempt_number").notNull(),
    httpStatus: integer("http_status"),
    latencyMs: integer("latency_ms"),
    requestHeaders: jsonb("request_headers")
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    responseBody: text("response_body"),
    errorMessage: text("error_message"),
    isManualReplay: boolean("is_manual_replay").notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    unique("uq_webhook_attempts_delivery_attempt_number").on(
      table.deliveryId,
      table.attemptNumber
    ),
    check("webhook_attempts_attempt_number_positive", sql`attempt_number > 0`),
  ]
);

// Relations
export const workspacesRelations = relations(workspaces, ({ many }) => ({
  apiKeys: many(apiKeys),
  charges: many(charges),
  idempotencyKeys: many(idempotencyKeys),
  webhookEndpoints: many(webhookEndpoints),
}));

export const apiKeysRelations = relations(apiKeys, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [apiKeys.workspaceId],
    references: [workspaces.id],
  }),
}));

export const chargesRelations = relations(charges, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [charges.workspaceId],
    references: [workspaces.id],
  }),
  events: many(chargeEvents),
}));

export const idempotencyKeysRelations = relations(idempotencyKeys, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [idempotencyKeys.workspaceId],
    references: [workspaces.id],
  }),
}));

export const chargeEventsRelations = relations(chargeEvents, ({ one, many }) => ({
  charge: one(charges, {
    fields: [chargeEvents.chargeId],
    references: [charges.id],
  }),
  outboxEvents: many(outboxEvents),
  webhookDeliveries: many(webhookDeliveries),
}));

export const outboxEventsRelations = relations(outboxEvents, ({ one }) => ({
  event: one(chargeEvents, {
    fields: [outboxEvents.eventId],
    references: [chargeEvents.id],
  }),
}));

export const webhookEndpointsRelations = relations(webhookEndpoints, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [webhookEndpoints.workspaceId],
    references: [workspaces.id],
  }),
  deliveries: many(webhookDeliveries),
}));

export const webhookDeliveriesRelations = relations(webhookDeliveries, ({ one, many }) => ({
  event: one(chargeEvents, {
    fields: [webhookDeliveries.eventId],
    references: [chargeEvents.id],
  }),
  endpoint: one(webhookEndpoints, {
    fields: [webhookDeliveries.endpointId],
    references: [webhookEndpoints.id],
  }),
  attempts: many(webhookAttempts),
}));

export const webhookAttemptsRelations = relations(webhookAttempts, ({ one }) => ({
  delivery: one(webhookDeliveries, {
    fields: [webhookAttempts.deliveryId],
    references: [webhookDeliveries.id],
  }),
}));

// Inferred Types
export type Workspace = typeof workspaces.$inferSelect;
export type NewWorkspace = typeof workspaces.$inferInsert;
export type ApiKey = typeof apiKeys.$inferSelect;
export type NewApiKey = typeof apiKeys.$inferInsert;
export type Charge = typeof charges.$inferSelect;
export type NewCharge = typeof charges.$inferInsert;
export type IdempotencyKey = typeof idempotencyKeys.$inferSelect;
export type NewIdempotencyKey = typeof idempotencyKeys.$inferInsert;
export type ChargeEvent = typeof chargeEvents.$inferSelect;
export type NewChargeEvent = typeof chargeEvents.$inferInsert;
export type OutboxEvent = typeof outboxEvents.$inferSelect;
export type NewOutboxEvent = typeof outboxEvents.$inferInsert;
export type WebhookEndpoint = typeof webhookEndpoints.$inferSelect;
export type NewWebhookEndpoint = typeof webhookEndpoints.$inferInsert;
export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;
export type NewWebhookDelivery = typeof webhookDeliveries.$inferInsert;
export type WebhookAttempt = typeof webhookAttempts.$inferSelect;
export type NewWebhookAttempt = typeof webhookAttempts.$inferInsert;
