import { describe, expect, it } from "vitest";
import {
  canonicalizeJson,
  decryptSecret,
  encryptSecret,
  hashNormalizedRequestBody,
  hmacSha256Hex,
  sha256Hex,
  verifyHmacSignature,
} from "../src/lib/crypto.js";

const TEST_MASTER_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const OTHER_MASTER_KEY =
  "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

describe("Crypto & Hashing Utilities", () => {
  it("computes standard SHA-256 hex digest", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
  });

  it("signs and verifies HMAC-SHA256 signatures safely", () => {
    const payload = '{"event":"charge.paid","amountCents":4990}';
    const secret = "whsec_test_secret";
    const sig = hmacSha256Hex(payload, secret);

    expect(sig).toHaveLength(64);
    expect(verifyHmacSignature(payload, secret, sig)).toBe(true);
    expect(verifyHmacSignature(`${payload} `, secret, sig)).toBe(false);
    expect(verifyHmacSignature(payload, "wrong_secret", sig)).toBe(false);
    expect(verifyHmacSignature(payload, secret, "not-valid-hex")).toBe(false);
  });

  it("encrypts and decrypts webhook secrets with AES-256-GCM", () => {
    const plaintext = "whsec_super_secret_value_123";
    const encryptedA = encryptSecret(plaintext, TEST_MASTER_KEY);
    const encryptedB = encryptSecret(plaintext, TEST_MASTER_KEY);

    expect(encryptedA.startsWith("v1:")).toBe(true);
    // Random IV ensures semantic security
    expect(encryptedA).not.toBe(encryptedB);
    expect(decryptSecret(encryptedA, TEST_MASTER_KEY)).toBe(plaintext);
    expect(decryptSecret(encryptedB, TEST_MASTER_KEY)).toBe(plaintext);

    // Wrong key or tampered payload fails authentication
    expect(() => decryptSecret(encryptedA, OTHER_MASTER_KEY)).toThrow();
    const parts = encryptedA.split(":");
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:AAAA`;
    expect(() => decryptSecret(tampered, TEST_MASTER_KEY)).toThrow();
  });

  it("normalizes JSON object key order when hashing request bodies", () => {
    const bodyA = {
      amountCents: 1000,
      metadata: { z: 1, a: { second: true, first: false } },
      description: "Test",
    };
    const bodyB = {
      description: "Test",
      metadata: { a: { first: false, second: true }, z: 1 },
      amountCents: 1000,
    };
    const bodyC = {
      amountCents: 2000,
      metadata: { z: 1, a: { first: false, second: true } },
      description: "Test",
    };

    expect(canonicalizeJson(bodyA)).toBe(canonicalizeJson(bodyB));
    expect(hashNormalizedRequestBody(bodyA)).toBe(hashNormalizedRequestBody(bodyB));
    expect(hashNormalizedRequestBody(bodyA)).not.toBe(hashNormalizedRequestBody(bodyC));
  });
});
