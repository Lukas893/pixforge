import type {
  ChargeResponse,
  ChargeStatus,
  CreateChargeInput,
  DemoSessionResponse,
  ListChargesResponse,
  ListWebhookDeliveriesResponse,
  ReplayWebhookDeliveryResponse,
  UpdateWebhookEndpointInput,
  WebhookDeliveryDetailResponse,
  WebhookEndpointResponse,
} from "@pixforge/shared";

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") || "http://127.0.0.1:3333";

export interface RateLimitSnapshot {
  limit: number;
  remaining: number;
  resetEpoch: number | null;
  degraded: boolean;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly isNetworkError: boolean;

  constructor(
    message: string,
    status: number,
    code: string,
    isNetworkError = false
  ) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.isNetworkError = isNetworkError;
  }
}

type RateLimitListener = (snapshot: RateLimitSnapshot) => void;

let rateLimitListener: RateLimitListener | null = null;

export function setRateLimitListener(listener: RateLimitListener | null): void {
  rateLimitListener = listener;
}

function captureRateLimitHeaders(headers: Headers): void {
  if (!rateLimitListener) return;
  const limitRaw = headers.get("x-ratelimit-limit");
  const remainingRaw = headers.get("x-ratelimit-remaining");
  if (!limitRaw || !remainingRaw) return;

  const limit = Number(limitRaw);
  const remaining = Number(remainingRaw);
  const resetRaw = headers.get("x-ratelimit-reset");
  const resetEpoch = resetRaw ? Number(resetRaw) : null;
  const degraded = Boolean(headers.get("x-ratelimit-status"));

  if (!Number.isNaN(limit) && !Number.isNaN(remaining)) {
    rateLimitListener({ limit, remaining, resetEpoch, degraded });
  }
}

async function apiRequest<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PATCH";
    apiKey?: string;
    body?: unknown;
    idempotencyKey?: string;
    timeoutMs?: number;
  } = {}
): Promise<{ data: T; replayed: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 6_000);

  const headers: Record<string, string> = {};
  if (options.apiKey) {
    headers["Authorization"] = `Bearer ${options.apiKey}`;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }

  try {
    const res = await fetch(`${API_BASE_URL}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    captureRateLimitHeaders(res.headers);
    const replayed = res.headers.get("idempotency-replayed") === "true";

    if (!res.ok) {
      let code = "HTTP_ERROR";
      let message = `Request failed with status ${res.status}`;
      try {
        const parsed = (await res.json()) as {
          error?: { code?: string; message?: string };
        };
        if (parsed.error?.code) code = parsed.error.code;
        if (parsed.error?.message) message = parsed.error.message;
      } catch {
        // Ignore non-JSON error body
      }
      throw new ApiClientError(message, res.status, code, false);
    }

    const data = (await res.json()) as T;
    return { data, replayed };
  } catch (err) {
    if (err instanceof ApiClientError) {
      throw err;
    }
    throw new ApiClientError(
      err instanceof Error ? err.message : "Unable to reach PixForge API",
      0,
      "NETWORK_UNAVAILABLE",
      true
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function createDemoSession(): Promise<DemoSessionResponse> {
  const { data } = await apiRequest<DemoSessionResponse>("/v1/demo/session", {
    method: "POST",
    timeoutMs: 4_000,
  });
  return data;
}

export async function listCharges(
  apiKey: string,
  status?: ChargeStatus
): Promise<ListChargesResponse> {
  const query = new URLSearchParams({ limit: "50" });
  if (status) query.set("status", status);
  const { data } = await apiRequest<ListChargesResponse>(
    `/v1/charges?${query.toString()}`,
    { apiKey }
  );
  return data;
}

export async function createCharge(
  apiKey: string,
  input: CreateChargeInput,
  idempotencyKey?: string
): Promise<{ charge: ChargeResponse; replayed: boolean }> {
  const { data, replayed } = await apiRequest<ChargeResponse>("/v1/charges", {
    method: "POST",
    apiKey,
    body: input,
    idempotencyKey,
  });
  return { charge: data, replayed };
}

export async function simulatePayCharge(
  apiKey: string,
  chargeId: string
): Promise<ChargeResponse> {
  const { data } = await apiRequest<ChargeResponse>(
    `/v1/sandbox/charges/${chargeId}/pay`,
    {
      method: "POST",
      apiKey,
    }
  );
  return data;
}

export async function listWebhookEndpoints(
  apiKey: string
): Promise<WebhookEndpointResponse[]> {
  const { data } = await apiRequest<{ data: WebhookEndpointResponse[] }>(
    "/v1/webhooks/endpoints",
    { apiKey }
  );
  return data.data;
}

export async function updateWebhookEndpoint(
  apiKey: string,
  endpointId: string,
  input: UpdateWebhookEndpointInput
): Promise<WebhookEndpointResponse> {
  const { data } = await apiRequest<WebhookEndpointResponse>(
    `/v1/webhooks/endpoints/${endpointId}`,
    {
      method: "PATCH",
      apiKey,
      body: input,
    }
  );
  return data;
}

export async function listWebhookDeliveries(
  apiKey: string
): Promise<ListWebhookDeliveriesResponse> {
  const { data } = await apiRequest<ListWebhookDeliveriesResponse>(
    "/v1/webhooks/deliveries?limit=50",
    { apiKey }
  );
  return data;
}

export async function getWebhookDeliveryDetail(
  apiKey: string,
  deliveryId: string
): Promise<WebhookDeliveryDetailResponse> {
  const { data } = await apiRequest<WebhookDeliveryDetailResponse>(
    `/v1/webhooks/deliveries/${deliveryId}`,
    { apiKey }
  );
  return data;
}

export async function replayWebhookDelivery(
  apiKey: string,
  deliveryId: string
): Promise<ReplayWebhookDeliveryResponse> {
  const { data } = await apiRequest<ReplayWebhookDeliveryResponse>(
    `/v1/webhooks/deliveries/${deliveryId}/replay`,
    {
      method: "POST",
      apiKey,
    }
  );
  return data;
}
