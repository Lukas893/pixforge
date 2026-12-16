import { randomUUID } from "node:crypto";
import type {
  ChargeResponse,
  CreateChargeInput,
  ListChargesQuery,
  ListChargesResponse,
} from "@pixforge/shared";
import { and, desc, eq } from "drizzle-orm";
import { db, type Database } from "../../db/index.js";
import { chargeEvents, charges, outboxEvents, type Charge } from "../../db/schema.js";
import { AppError } from "../../shared/errors.js";
import type { RealtimeEventBus } from "../../realtime/eventBus.js";
import { generateSimulatedPixPayload } from "./pixPayload.js";

const WEBHOOK_DISPATCH_TOPIC = "webhook.dispatch";

export function serializeCharge(row: Charge): ChargeResponse {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    externalId: row.externalId,
    amountCents: row.amountCents,
    status: row.status,
    description: row.description,
    pixEmvPayload: row.pixEmvPayload,
    metadata: row.metadata,
    expiresAt: row.expiresAt.toISOString(),
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface ChargesService {
  createCharge(workspaceId: string, input: CreateChargeInput): Promise<ChargeResponse>;
  listCharges(workspaceId: string, query: ListChargesQuery): Promise<ListChargesResponse>;
  getChargeById(workspaceId: string, chargeId: string): Promise<ChargeResponse>;
  simulatePayCharge(workspaceId: string, chargeId: string): Promise<ChargeResponse>;
}

export function createChargesService(
  database: Database = db,
  nowProvider: () => Date = () => new Date(),
  eventBus?: RealtimeEventBus
): ChargesService {
  const publishChargeEvent = (
    type: "charge.created" | "charge.paid",
    eventId: string,
    workspaceId: string,
    charge: ChargeResponse,
    at: Date
  ): void => {
    if (!eventBus) return;
    void eventBus
      .publish({
        id: eventId,
        type,
        workspaceId,
        timestamp: at.toISOString(),
        data: { charge },
      })
      .catch(() => {
        // Non-fatal: DB transaction already committed
      });
  };

  return {
    async createCharge(
      workspaceId: string,
      input: CreateChargeInput
    ): Promise<ChargeResponse> {
      const now = nowProvider();
      const chargeId = randomUUID();
      const expiresAt = new Date(now.getTime() + input.expiresInSeconds * 1000);
      const pixEmvPayload = generateSimulatedPixPayload({
        chargeId,
        amountCents: input.amountCents,
        description: input.description ?? null,
      });

      const { serialized, eventId } = await database.transaction(async (tx) => {
        const [createdCharge] = await tx
          .insert(charges)
          .values({
            id: chargeId,
            workspaceId,
            externalId: input.externalId ?? null,
            amountCents: input.amountCents,
            status: "PENDING",
            description: input.description ?? null,
            pixEmvPayload,
            metadata: input.metadata,
            expiresAt,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        if (!createdCharge) {
          throw new Error("Failed to insert charge record");
        }

        const serializedCharge = serializeCharge(createdCharge);

        const [createdEvent] = await tx
          .insert(chargeEvents)
          .values({
            chargeId: createdCharge.id,
            type: "charge.created",
            payload: { charge: serializedCharge },
            createdAt: now,
          })
          .returning();

        if (!createdEvent) {
          throw new Error("Failed to insert charge.created event");
        }

        await tx.insert(outboxEvents).values({
          aggregateId: createdCharge.id,
          eventId: createdEvent.id,
          topic: WEBHOOK_DISPATCH_TOPIC,
          payload: {
            eventId: createdEvent.id,
            eventType: createdEvent.type,
            workspaceId,
            charge: serializedCharge,
          },
          status: "PENDING",
          nextRetryAt: now,
          createdAt: now,
        });

        return { serialized: serializedCharge, eventId: createdEvent.id };
      });

      publishChargeEvent("charge.created", eventId, workspaceId, serialized, now);
      return serialized;
    },

    async listCharges(
      workspaceId: string,
      query: ListChargesQuery
    ): Promise<ListChargesResponse> {
      const filters = [eq(charges.workspaceId, workspaceId)];
      if (query.status) {
        filters.push(eq(charges.status, query.status));
      }

      const rows = await database
        .select()
        .from(charges)
        .where(and(...filters))
        .orderBy(desc(charges.createdAt))
        .limit(query.limit)
        .offset(query.offset);

      const data = rows.map(serializeCharge);
      return {
        data,
        pagination: {
          limit: query.limit,
          offset: query.offset,
          count: data.length,
        },
      };
    },

    async getChargeById(workspaceId: string, chargeId: string): Promise<ChargeResponse> {
      const rows = await database
        .select()
        .from(charges)
        .where(and(eq(charges.id, chargeId), eq(charges.workspaceId, workspaceId)))
        .limit(1);

      const charge = rows[0];
      if (!charge) {
        throw AppError.notFound("CHARGE_NOT_FOUND", `Charge ${chargeId} not found`);
      }

      return serializeCharge(charge);
    },

    async simulatePayCharge(
      workspaceId: string,
      chargeId: string
    ): Promise<ChargeResponse> {
      const now = nowProvider();

      const { serialized, eventId } = await database.transaction(async (tx) => {
        const lockedRows = await tx
          .select()
          .from(charges)
          .where(and(eq(charges.id, chargeId), eq(charges.workspaceId, workspaceId)))
          .for("update");

        const existing = lockedRows[0];
        if (!existing) {
          throw AppError.notFound("CHARGE_NOT_FOUND", `Charge ${chargeId} not found`);
        }

        if (existing.status !== "PENDING") {
          throw AppError.conflict(
            "CHARGE_NOT_PAYABLE",
            `Charge ${chargeId} cannot be paid in status ${existing.status}`,
            { currentStatus: existing.status }
          );
        }

        if (existing.expiresAt.getTime() <= now.getTime()) {
          throw AppError.conflict(
            "CHARGE_EXPIRED",
            `Charge ${chargeId} has expired and cannot be paid`,
            { expiresAt: existing.expiresAt.toISOString() }
          );
        }

        const [updatedCharge] = await tx
          .update(charges)
          .set({
            status: "PAID",
            paidAt: now,
            updatedAt: now,
          })
          .where(eq(charges.id, existing.id))
          .returning();

        if (!updatedCharge) {
          throw new Error("Failed to update charge to PAID");
        }

        const serializedCharge = serializeCharge(updatedCharge);

        const [paidEvent] = await tx
          .insert(chargeEvents)
          .values({
            chargeId: updatedCharge.id,
            type: "charge.paid",
            payload: { charge: serializedCharge },
            createdAt: now,
          })
          .returning();

        if (!paidEvent) {
          throw new Error("Failed to insert charge.paid event");
        }

        await tx.insert(outboxEvents).values({
          aggregateId: updatedCharge.id,
          eventId: paidEvent.id,
          topic: WEBHOOK_DISPATCH_TOPIC,
          payload: {
            eventId: paidEvent.id,
            eventType: paidEvent.type,
            workspaceId,
            charge: serializedCharge,
          },
          status: "PENDING",
          nextRetryAt: now,
          createdAt: now,
        });

        return { serialized: serializedCharge, eventId: paidEvent.id };
      });

      publishChargeEvent("charge.paid", eventId, workspaceId, serialized, now);
      return serialized;
    },
  };
}
