import { hmacSha256Hex, verifyHmacSignature } from "./crypto.js";

export const WEBHOOK_TIMESTAMP_HEADER = "X-PixForge-Timestamp";
export const WEBHOOK_SIGNATURE_HEADER = "X-PixForge-Signature";
export const DEFAULT_SIGNATURE_TOLERANCE_SECONDS = 300;

export interface WebhookSignatureHeaders {
  timestamp: string;
  signature: string;
}

export function buildWebhookSignatureHeaders(
  rawBody: string,
  secret: string,
  timestampSeconds: number = Math.floor(Date.now() / 1000)
): WebhookSignatureHeaders {
  const ts = String(timestampSeconds);
  const signedPayload = `${ts}.${rawBody}`;
  const v1 = hmacSha256Hex(signedPayload, secret);

  return {
    timestamp: ts,
    signature: `t=${ts},v1=${v1}`,
  };
}

export interface VerifyWebhookSignatureOptions {
  toleranceSeconds?: number;
  nowSeconds?: number;
}

export function verifyWebhookSignatureHeader(
  rawBody: string,
  secret: string,
  signatureHeader: string,
  options: VerifyWebhookSignatureOptions = {}
): boolean {
  const entries = signatureHeader.split(",").map((part) => part.trim());
  let timestamp: string | undefined;
  let v1: string | undefined;

  for (const entry of entries) {
    const eqIndex = entry.indexOf("=");
    if (eqIndex === -1) continue;
    const key = entry.slice(0, eqIndex).trim();
    const val = entry.slice(eqIndex + 1).trim();
    if (key === "t") timestamp = val;
    if (key === "v1") v1 = val;
  }

  if (!timestamp || !v1 || !/^\d+$/.test(timestamp)) {
    return false;
  }

  const parsedTs = Number(timestamp);
  const tolerance = options.toleranceSeconds ?? DEFAULT_SIGNATURE_TOLERANCE_SECONDS;
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (Math.abs(nowSeconds - parsedTs) > tolerance) {
    return false;
  }

  return verifyHmacSignature(`${timestamp}.${rawBody}`, secret, v1);
}

const SENSITIVE_HEADER_NAMES = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "proxy-authorization",
]);

export function sanitizeHeadersForAudit(
  headers: Record<string, string>
): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!SENSITIVE_HEADER_NAMES.has(key.toLowerCase())) {
      sanitized[key] = value;
    }
  }
  return sanitized;
}
