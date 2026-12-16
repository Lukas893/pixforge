import { describe, expect, it } from "vitest";
import {
  computeCrc16Ccitt,
  generateSimulatedPixPayload,
  SIMULATED_MERCHANT_CITY,
  SIMULATED_MERCHANT_NAME,
  SIMULATED_PIX_GUI,
} from "../src/modules/charges/pixPayload.js";

describe("Simulated Pix EMV Payload", () => {
  it("generates an explicitly simulated non-BCB payload with valid CRC-16", () => {
    const payload = generateSimulatedPixPayload({
      chargeId: "123e4567-e89b-12d3-a456-426614174000",
      amountCents: 4990,
      description: "Pedido #42 - Café",
    });

    // Explicitly simulated and never uses real BCB GUI
    expect(payload).toContain(SIMULATED_PIX_GUI);
    expect(payload).toContain("NON-BCB:");
    expect(payload).toContain(SIMULATED_MERCHANT_NAME);
    expect(payload).toContain(SIMULATED_MERCHANT_CITY);
    expect(payload).not.toContain("br.gov.bcb.pix");

    // Contains amount formatted with 2 decimals (tag 54, length 05, value 49.90)
    expect(payload).toContain("540549.90");

    // CRC-16/CCITT-FALSE verification
    const bodyWithoutCrc = payload.slice(0, -4);
    const appendedCrc = payload.slice(-4);
    expect(bodyWithoutCrc.endsWith("6304")).toBe(true);
    expect(appendedCrc).toBe(computeCrc16Ccitt(bodyWithoutCrc));
  });

  it("throws when amountCents is not a positive integer", () => {
    expect(() =>
      generateSimulatedPixPayload({
        chargeId: "123e4567-e89b-12d3-a456-426614174000",
        amountCents: 0,
      })
    ).toThrow();

    expect(() =>
      generateSimulatedPixPayload({
        chargeId: "123e4567-e89b-12d3-a456-426614174000",
        amountCents: 12.5,
      })
    ).toThrow();
  });
});
