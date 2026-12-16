import { describe, expect, it, vi } from "vitest";
import {
  isBlockedIpAddress,
  MAX_WEBHOOK_RESPONSE_BODY_BYTES,
  safeWebhookFetch,
  validateWebhookUrl,
  type DnsLookupFn,
} from "../src/lib/ssrf.js";

describe("SSRF Protection (ssrf.ts)", () => {
  describe("isBlockedIpAddress", () => {
    it("blocks private, loopback, link-local, metadata, and reserved IPv4 addresses", () => {
      const blockedIpv4 = [
        "0.0.0.0",
        "10.0.0.1",
        "10.255.255.254",
        "100.64.0.1",
        "127.0.0.1",
        "127.10.20.30",
        "169.254.169.254",
        "172.16.0.1",
        "172.31.255.254",
        "192.168.0.1",
        "192.168.1.254",
        "224.0.0.1",
        "255.255.255.255",
      ];

      for (const ip of blockedIpv4) {
        expect(isBlockedIpAddress(ip), `Expected ${ip} to be blocked`).toBe(true);
      }
    });

    it("blocks IPv6 loopback, ULA, link-local, multicast, and IPv4-mapped private addresses", () => {
      const blockedIpv6 = [
        "::1",
        "::",
        "fc00::1",
        "fd12:3456:789a::1",
        "fe80::1",
        "ff02::1",
        "::ffff:127.0.0.1",
        "::ffff:169.254.169.254",
        "::ffff:10.0.0.1",
        "64:ff9b::127.0.0.1",
      ];

      for (const ip of blockedIpv6) {
        expect(isBlockedIpAddress(ip), `Expected ${ip} to be blocked`).toBe(true);
      }
    });

    it("allows public IPv4 and IPv6 addresses", () => {
      const publicIps = [
        "1.1.1.1",
        "8.8.8.8",
        "93.184.216.34",
        "172.32.0.1",
        "192.169.0.1",
        "2606:4700:4700::1111",
        "2001:4860:4860::8888",
      ];

      for (const ip of publicIps) {
        expect(isBlockedIpAddress(ip), `Expected ${ip} to be allowed`).toBe(false);
      }
    });
  });

  describe("validateWebhookUrl", () => {
    it("blocks invalid protocols and URLs containing credentials", async () => {
      await expect(validateWebhookUrl("file:///etc/passwd")).rejects.toMatchObject({
        code: "INVALID_WEBHOOK_URL_SCHEME",
      });
      await expect(validateWebhookUrl("ftp://example.com/hook")).rejects.toMatchObject({
        code: "INVALID_WEBHOOK_URL_SCHEME",
      });
      await expect(validateWebhookUrl("gopher://127.0.0.1:6379/_INFO")).rejects.toMatchObject(
        {
          code: "INVALID_WEBHOOK_URL_SCHEME",
        }
      );
      await expect(
        validateWebhookUrl("https://user:pass@example.com/webhook")
      ).rejects.toMatchObject({
        code: "INVALID_WEBHOOK_URL_CREDENTIALS",
      });
    });

    it("blocks localhost, loopback, private IPv4, cloud metadata, and IPv6 ::1", async () => {
      const blockedUrls = [
        "http://localhost:3333/hook",
        "http://api.localhost/hook",
        "http://127.0.0.1:8080/hook",
        "http://10.0.0.10/hook",
        "http://172.16.5.4/hook",
        "http://192.168.1.50/hook",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]:3000/hook",
      ];

      for (const url of blockedUrls) {
        await expect(validateWebhookUrl(url), `Expected ${url} to be blocked`).rejects.toMatchObject(
          { code: "SSRF_BLOCKED" }
        );
      }
    });

    it("blocks hostnames whose DNS resolves to any private IP (anti-rebinding)", async () => {
      const mixedLookup: DnsLookupFn = async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ];

      await expect(
        validateWebhookUrl("https://rebind.attacker.test/hook", {
          dnsLookup: mixedLookup,
        })
      ).rejects.toMatchObject({ code: "SSRF_BLOCKED" });
    });

    it("allows public hostnames resolving exclusively to public IPs", async () => {
      const publicLookup: DnsLookupFn = async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
      ];

      const target = await validateWebhookUrl("https://webhooks.merchant.example/pix", {
        dnsLookup: publicLookup,
      });

      expect(target.url.hostname).toBe("webhooks.merchant.example");
      expect(target.resolvedAddresses).toEqual([
        "93.184.216.34",
        "2606:2800:220:1:248:1893:25c8:1946",
      ]);
    });

    it("grants controlled bypass ONLY when isInternalDemo is explicitly true", async () => {
      const target = await validateWebhookUrl("http://127.0.0.1:3333/internal/demo-webhook", {
        isInternalDemo: true,
      });
      expect(target.url.hostname).toBe("127.0.0.1");
    });
  });

  describe("safeWebhookFetch", () => {
    it("blocks 3xx redirects with redirect: 'manual' and caps response body to 4KB", async () => {
      const publicLookup: DnsLookupFn = async () => [
        { address: "93.184.216.34", family: 4 },
      ];

      const redirectFetch = vi.fn(
        async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1" } })
      );

      const redirectRes = await safeWebhookFetch({
        url: "https://webhooks.merchant.example/redirect",
        body: "{}",
        headers: { "Content-Type": "application/json" },
        dnsLookup: publicLookup,
        fetchImpl: redirectFetch as unknown as typeof fetch,
      });

      expect(redirectFetch).toHaveBeenCalledWith(
        "https://webhooks.merchant.example/redirect",
        expect.objectContaining({ redirect: "manual", method: "POST" })
      );
      expect(redirectRes.ok).toBe(false);
      expect(redirectRes.httpStatus).toBe(302);
      expect(redirectRes.errorMessage).toContain("Redirect response (302) blocked");

      // Truncate oversized response body to 4KB
      const oversizedPayload = "A".repeat(MAX_WEBHOOK_RESPONSE_BODY_BYTES + 2_000);
      const bigBodyFetch = vi.fn(async () => new Response(oversizedPayload, { status: 200 }));

      const okRes = await safeWebhookFetch({
        url: "https://webhooks.merchant.example/ok",
        body: "{}",
        headers: { "Content-Type": "application/json" },
        dnsLookup: publicLookup,
        fetchImpl: bigBodyFetch as unknown as typeof fetch,
      });

      expect(okRes.ok).toBe(true);
      expect(okRes.httpStatus).toBe(200);
      expect(okRes.responseBody?.endsWith("...[truncated]")).toBe(true);
      expect(Buffer.byteLength(okRes.responseBody ?? "", "utf8")).toBeLessThanOrEqual(
        MAX_WEBHOOK_RESPONSE_BODY_BYTES + 32
      );
    });
  });
});
