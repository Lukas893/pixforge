import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const AES_GCM_ALGORITHM = "aes-256-gcm";
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const MASTER_KEY_LENGTH_BYTES = 32;
const PAYLOAD_VERSION = "v1";

function decodeMasterKey(masterKeyHex: string): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(masterKeyHex)) {
    throw new Error("Master key must be a 64-character hexadecimal string (32 bytes)");
  }

  const key = Buffer.from(masterKeyHex, "hex");
  if (key.length !== MASTER_KEY_LENGTH_BYTES) {
    throw new Error(`Master key must be exactly ${MASTER_KEY_LENGTH_BYTES} bytes`);
  }

  return key;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function hmacSha256Hex(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

export function verifyHmacSignature(
  payload: string,
  secret: string,
  signatureHex: string
): boolean {
  if (!/^[0-9a-fA-F]{64}$/.test(signatureHex)) {
    return false;
  }

  const expected = Buffer.from(hmacSha256Hex(payload, secret), "hex");
  const received = Buffer.from(signatureHex, "hex");
  if (expected.length !== received.length) {
    return false;
  }

  return timingSafeEqual(expected, received);
}

function normalizeJsonValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(normalizeJsonValue);
  }

  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const val = record[key];
    if (val !== undefined) {
      sorted[key] = normalizeJsonValue(val);
    }
  }
  return sorted;
}

export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(normalizeJsonValue(value ?? null));
}

export function hashNormalizedRequestBody(body: unknown): string {
  return sha256Hex(canonicalizeJson(body));
}

export function encryptSecret(plaintext: string, masterKeyHex: string): string {
  const key = decodeMasterKey(masterKeyHex);
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(AES_GCM_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });

  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    PAYLOAD_VERSION,
    iv.toString("base64"),
    authTag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

export function decryptSecret(encryptedPayload: string, masterKeyHex: string): string {
  const parts = encryptedPayload.split(":");
  if (parts.length !== 4 || parts[0] !== PAYLOAD_VERSION) {
    throw new Error("Invalid encrypted secret format");
  }

  const [, ivBase64, authTagBase64, ciphertextBase64] = parts;
  if (!ivBase64 || !authTagBase64 || !ciphertextBase64) {
    throw new Error("Incomplete encrypted secret payload");
  }

  const key = decodeMasterKey(masterKeyHex);
  const iv = Buffer.from(ivBase64, "base64");
  const authTag = Buffer.from(authTagBase64, "base64");
  const ciphertext = Buffer.from(ciphertextBase64, "base64");

  if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new Error("Invalid IV or authentication tag length");
  }

  const decipher = createDecipheriv(AES_GCM_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}
