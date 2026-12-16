import type { LookupAddress } from "node:dns";
import { lookup as dnsLookupNative } from "node:dns/promises";
import { isIP } from "node:net";
import { AppError } from "../shared/errors.js";

export const DEFAULT_WEBHOOK_TIMEOUT_MS = 5_000;
export const MAX_WEBHOOK_RESPONSE_BODY_BYTES = 4_096;

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const defaultDnsLookup: DnsLookupFn = async (hostname: string) => {
  const results: LookupAddress[] = await dnsLookupNative(hostname, {
    all: true,
    verbatim: true,
  });
  return results;
};

function ipv4ToUint32(ip: string): number | null {
  const octets = ip.split(".");
  if (octets.length !== 4) return null;

  let value = 0;
  for (const part of octets) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

function isInIpv4Cidr(ipUint32: number, baseIp: string, prefixBits: number): boolean {
  const base = ipv4ToUint32(baseIp);
  if (base === null) return false;
  const mask = prefixBits === 0 ? 0 : (~0 << (32 - prefixBits)) >>> 0;
  return (ipUint32 & mask) === (base & mask);
}

const BLOCKED_IPV4_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8], // "This" network (RFC 1122)
  ["10.0.0.0", 8], // Private (RFC 1918)
  ["100.64.0.0", 10], // Shared / CGNAT (RFC 6598)
  ["127.0.0.0", 8], // Loopback (RFC 1122)
  ["169.254.0.0", 16], // Link-local & cloud metadata (RFC 3927)
  ["172.16.0.0", 12], // Private (RFC 1918)
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.168.0.0", 16], // Private (RFC 1918)
  ["198.18.0.0", 15], // Benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // Multicast
  ["240.0.0.0", 4], // Reserved & broadcast
];

function expandIpv6ToGroups(rawIp: string): number[] | null {
  const withoutZone = rawIp.split("%")[0]?.toLowerCase() ?? "";
  if (!withoutZone) return null;

  // Handle embedded IPv4 suffix (e.g., ::ffff:127.0.0.1)
  let normalized = withoutZone;
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const ipv4Part = normalized.slice(lastColon + 1);
    const ipv4Num = ipv4ToUint32(ipv4Part);
    if (ipv4Num === null) return null;
    const hi = ((ipv4Num >>> 16) & 0xffff).toString(16);
    const lo = (ipv4Num & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter((s) => s.length > 0) : [];
  const right = halves[1] ? halves[1].split(":").filter((s) => s.length > 0) : [];

  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;

  const allHex = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (allHex.length !== 8) return null;

  const groups: number[] = [];
  for (const hex of allHex) {
    if (!/^[0-9a-f]{1,4}$/.test(hex)) return null;
    groups.push(parseInt(hex, 16));
  }
  return groups;
}

function isBlockedIpv4(ip: string): boolean {
  const uint32 = ipv4ToUint32(ip);
  if (uint32 === null) return true;
  return BLOCKED_IPV4_CIDRS.some(([base, bits]) => isInIpv4Cidr(uint32, base, bits));
}

function isBlockedIpv6(ip: string): boolean {
  const groups = expandIpv6ToGroups(ip);
  if (!groups) return true;

  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0) {
    if (g7 === 0 || g7 === 1) return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6) -> check embedded IPv4
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    const ipv4 = `${(g6 >>> 8) & 0xff}.${g6 & 0xff}.${(g7 >>> 8) & 0xff}.${g7 & 0xff}`;
    return isBlockedIpv4(ipv4);
  }

  // 64:ff9b::/96 (NAT64 well-known prefix) -> check embedded IPv4
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    const ipv4 = `${(g6 >>> 8) & 0xff}.${g6 & 0xff}.${(g7 >>> 8) & 0xff}.${g7 & 0xff}`;
    return isBlockedIpv4(ipv4);
  }

  // 100::/64 (discard-only)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;

  // 2001:db8::/32 (documentation)
  if (g0 === 0x2001 && g1 === 0x0db8) return true;

  // fc00::/7 (unique local addresses: fc00:: - fdff::)
  if ((g0 & 0xfe00) === 0xfc00) return true;

  // fe80::/10 (link-local: fe80:: - febf::)
  if ((g0 & 0xffc0) === 0xfe80) return true;

  // ff00::/8 (multicast)
  if ((g0 & 0xff00) === 0xff00) return true;

  return false;
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, "");
  const withoutZone = cleaned.split("%")[0] ?? "";
  const version = isIP(withoutZone);

  if (version === 4) {
    return isBlockedIpv4(withoutZone);
  }
  if (version === 6) {
    return isBlockedIpv6(withoutZone);
  }
  // Unparseable IP is blocked defensively
  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  return (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    normalized === "metadata.google.internal"
  );
}

export interface ValidateWebhookUrlOptions {
  isInternalDemo?: boolean;
  dnsLookup?: DnsLookupFn;
}

export interface ValidatedWebhookTarget {
  url: URL;
  resolvedAddresses: string[];
}

export async function validateWebhookUrl(
  rawUrl: string,
  options: ValidateWebhookUrlOptions = {}
): Promise<ValidatedWebhookTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw AppError.badRequest("INVALID_WEBHOOK_URL", "Webhook URL is malformed");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw AppError.badRequest(
      "INVALID_WEBHOOK_URL_SCHEME",
      "Webhook URL must use http: or https: protocol"
    );
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw AppError.badRequest(
      "INVALID_WEBHOOK_URL_CREDENTIALS",
      "Webhook URL must not contain embedded credentials"
    );
  }

  // Controlled exception exclusively for internal demo endpoints persisted in DB
  if (options.isInternalDemo === true) {
    return { url: parsed, resolvedAddresses: [] };
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!hostname) {
    throw AppError.badRequest("INVALID_WEBHOOK_URL", "Webhook URL must contain a hostname");
  }

  if (isBlockedHostname(hostname)) {
    throw AppError.badRequest(
      "SSRF_BLOCKED",
      `Webhook host '${hostname}' is blocked by SSRF policy`
    );
  }

  const ipVersion = isIP(hostname);
  if (ipVersion !== 0) {
    if (isBlockedIpAddress(hostname)) {
      throw AppError.badRequest(
        "SSRF_BLOCKED",
        `Webhook IP address '${hostname}' is in a private or reserved range`
      );
    }
    return { url: parsed, resolvedAddresses: [hostname] };
  }

  const lookupFn = options.dnsLookup ?? defaultDnsLookup;
  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(hostname);
  } catch {
    throw AppError.badRequest(
      "WEBHOOK_DNS_RESOLUTION_FAILED",
      `Unable to resolve hostname '${hostname}'`
    );
  }

  if (records.length === 0) {
    throw AppError.badRequest(
      "WEBHOOK_DNS_RESOLUTION_FAILED",
      `Hostname '${hostname}' did not resolve to any IP address`
    );
  }

  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      throw AppError.badRequest(
        "SSRF_BLOCKED",
        `Webhook host '${hostname}' resolved to blocked address '${record.address}'`
      );
    }
  }

  return {
    url: parsed,
    resolvedAddresses: records.map((r) => r.address),
  };
}

export async function readBoundedResponseBody(
  response: Response,
  maxBytes: number = MAX_WEBHOOK_RESPONSE_BODY_BYTES
): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    const buf = Buffer.from(text, "utf8");
    if (buf.byteLength <= maxBytes) return text;
    return `${buf.subarray(0, maxBytes).toString("utf8")}...[truncated]`;
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let truncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      const chunk = Buffer.from(value);
      const remaining = maxBytes - totalBytes;
      if (chunk.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(chunk.subarray(0, remaining));
          totalBytes += remaining;
        }
        truncated = true;
        await reader.cancel();
        break;
      }

      chunks.push(chunk);
      totalBytes += chunk.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const text = Buffer.concat(chunks, totalBytes).toString("utf8");
  return truncated ? `${text}...[truncated]` : text;
}

export interface SafeWebhookFetchInput {
  url: string;
  body: string;
  headers: Record<string, string>;
  isInternalDemo?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  dnsLookup?: DnsLookupFn;
  fetchImpl?: typeof fetch;
}

export interface SafeWebhookFetchResult {
  ok: boolean;
  httpStatus: number | null;
  responseBody: string | null;
  errorMessage: string | null;
  latencyMs: number;
}

export async function safeWebhookFetch(
  input: SafeWebhookFetchInput
): Promise<SafeWebhookFetchResult> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS;
  const maxResponseBytes = input.maxResponseBytes ?? MAX_WEBHOOK_RESPONSE_BODY_BYTES;
  const fetchFn = input.fetchImpl ?? fetch;

  const started = Date.now();

  try {
    await validateWebhookUrl(input.url, {
      isInternalDemo: input.isInternalDemo,
      dnsLookup: input.dnsLookup,
    });
  } catch (err) {
    return {
      ok: false,
      httpStatus: null,
      responseBody: null,
      errorMessage: err instanceof Error ? err.message : "SSRF validation failed",
      latencyMs: Math.max(0, Date.now() - started),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchFn(input.url, {
      method: "POST",
      headers: input.headers,
      body: input.body,
      redirect: "manual",
      signal: controller.signal,
    });

    const latencyMs = Math.max(0, Date.now() - started);

    if (response.status >= 300 && response.status < 400) {
      return {
        ok: false,
        httpStatus: response.status,
        responseBody: null,
        errorMessage: `Redirect response (${response.status}) blocked by SSRF policy`,
        latencyMs,
      };
    }

    const responseBody = await readBoundedResponseBody(response, maxResponseBytes);
    const ok = response.status >= 200 && response.status < 300;

    return {
      ok,
      httpStatus: response.status,
      responseBody,
      errorMessage: ok ? null : `Webhook endpoint returned HTTP ${response.status}`,
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Math.max(0, Date.now() - started);
    const isAbort =
      err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
    return {
      ok: false,
      httpStatus: null,
      responseBody: null,
      errorMessage: isAbort
        ? `Webhook request timed out after ${timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : "Network error during webhook delivery",
      latencyMs,
    };
  } finally {
    clearTimeout(timer);
  }
}
