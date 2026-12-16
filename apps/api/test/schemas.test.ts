import {
  apiErrorBodySchema,
  chargeResponseSchema,
  createChargeSchema,
  listChargesQuerySchema,
} from "@pixforge/shared";
import { describe, expect, it } from "vitest";

describe("Shared Zod Contracts", () => {
  describe("createChargeSchema", () => {
    it("parses valid payload and applies defaults", () => {
      const parsed = createChargeSchema.parse({
        amountCents: 4990,
        description: "  Assinatura Pro  ",
        externalId: " order-123 ",
      });

      expect(parsed).toEqual({
        amountCents: 4990,
        description: "Assinatura Pro",
        externalId: "order-123",
        expiresInSeconds: 1800,
        metadata: {},
      });
    });

    it("rejects zero, negative, and non-integer amountCents", () => {
      expect(createChargeSchema.safeParse({ amountCents: 0 }).success).toBe(false);
      expect(createChargeSchema.safeParse({ amountCents: -100 }).success).toBe(false);
      expect(createChargeSchema.safeParse({ amountCents: 19.99 }).success).toBe(false);
    });

    it("rejects out-of-range expiresInSeconds", () => {
      expect(
        createChargeSchema.safeParse({ amountCents: 1000, expiresInSeconds: 30 }).success
      ).toBe(false);
      expect(
        createChargeSchema.safeParse({ amountCents: 1000, expiresInSeconds: 90_000 })
          .success
      ).toBe(false);
    });
  });

  describe("listChargesQuerySchema", () => {
    it("coerces pagination numbers and validates status", () => {
      const parsed = listChargesQuerySchema.parse({
        status: "PAID",
        limit: "50",
        offset: "10",
      });

      expect(parsed).toEqual({
        status: "PAID",
        limit: 50,
        offset: 10,
      });
    });

    it("rejects invalid status or limit > 100", () => {
      expect(listChargesQuerySchema.safeParse({ status: "UNKNOWN" }).success).toBe(false);
      expect(listChargesQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    });
  });

  describe("chargeResponseSchema & apiErrorBodySchema", () => {
    it("validates a complete charge response and standardized error body", () => {
      const charge = chargeResponseSchema.parse({
        id: "00000000-0000-4000-8000-000000000010",
        workspaceId: "00000000-0000-4000-8000-000000000001",
        externalId: "ext-1",
        amountCents: 2500,
        status: "PENDING",
        description: "Test charge",
        pixEmvPayload: "000201...6304ABCD",
        metadata: { plan: "pro" },
        expiresAt: "2026-12-16T22:00:00.000Z",
        paidAt: null,
        createdAt: "2026-12-16T21:30:00.000Z",
        updatedAt: "2026-12-16T21:30:00.000Z",
      });
      expect(charge.status).toBe("PENDING");

      const errorBody = apiErrorBodySchema.parse({
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
          details: { amountCents: ["Required"] },
        },
      });
      expect(errorBody.error.code).toBe("VALIDATION_ERROR");
    });
  });
});
