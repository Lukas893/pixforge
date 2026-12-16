export const SIMULATED_PIX_GUI = "pixforge.simulated.non-bcb";
export const SIMULATED_MERCHANT_NAME = "PIXFORGE SIMULATED";
export const SIMULATED_MERCHANT_CITY = "SANDBOX";

function encodeTlv(tag: string, value: string): string {
  const length = Buffer.byteLength(value, "utf8").toString().padStart(2, "0");
  return `${tag}${length}${value}`;
}

function sanitizeAscii(input: string, maxLength: number): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9 .\-_:/]/g, "")
    .trim()
    .slice(0, maxLength);
}

/**
 * Standard CRC-16/CCITT-FALSE (polynomial 0x1021, initial value 0xFFFF).
 */
export function computeCrc16Ccitt(payload: string): string {
  let crc = 0xffff;
  const bytes = Buffer.from(payload, "utf8");

  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }

  return crc.toString(16).toUpperCase().padStart(4, "0");
}

export interface SimulatedPixPayloadInput {
  chargeId: string;
  amountCents: number;
  description?: string | null;
}

/**
 * Generates an EMV-style TLV payload explicitly marked as SIMULATED / NON-BCB
 * so it cannot be accepted by real Brazilian Pix banking apps.
 */
export function generateSimulatedPixPayload(input: SimulatedPixPayloadInput): string {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new Error("amountCents must be a positive integer");
  }

  const amountFormatted = (input.amountCents / 100).toFixed(2);
  const compactTxId = `SIM${input.chargeId.replace(/-/g, "").slice(0, 22).toUpperCase()}`;

  const merchantAccountFields = [
    encodeTlv("00", SIMULATED_PIX_GUI),
    encodeTlv("01", `NON-BCB:${compactTxId}`),
  ];

  if (input.description) {
    const cleanDescription = sanitizeAscii(input.description, 40);
    if (cleanDescription.length > 0) {
      merchantAccountFields.push(encodeTlv("02", cleanDescription));
    }
  }

  const merchantAccountInfo = encodeTlv("26", merchantAccountFields.join(""));
  const additionalDataField = encodeTlv("62", encodeTlv("05", compactTxId));

  const payloadWithoutCrc = [
    encodeTlv("00", "01"),
    encodeTlv("01", "12"),
    merchantAccountInfo,
    encodeTlv("52", "0000"),
    encodeTlv("53", "986"),
    encodeTlv("54", amountFormatted),
    encodeTlv("58", "BR"),
    encodeTlv("59", SIMULATED_MERCHANT_NAME),
    encodeTlv("60", SIMULATED_MERCHANT_CITY),
    additionalDataField,
    "6304",
  ].join("");

  const crc = computeCrc16Ccitt(payloadWithoutCrc);
  return `${payloadWithoutCrc}${crc}`;
}
