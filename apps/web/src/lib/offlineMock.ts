import type {
  ChargeResponse,
  DemoSessionResponse,
  RealtimeEvent,
  WebhookAttemptResponse,
  WebhookDeliveryDetailResponse,
  WebhookSimulateMode,
} from "@pixforge/shared";

function makeUuid(suffix: string): string {
  return `00000000-0000-4000-8000-${suffix.padStart(12, "0").slice(-12)}`;
}

export function randomBrowserUuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  const hex = Math.floor(Math.random() * 0xffffffffffff)
    .toString(16)
    .padStart(12, "0");
  return makeUuid(hex);
}

export function buildSimulatedEmvPreview(chargeId: string, amountCents: number): string {
  const amount = (amountCents / 100).toFixed(2);
  const compact = `SIM${chargeId.replace(/-/g, "").slice(0, 18).toUpperCase()}`;
  return `00020101021226580024pixforge.simulated.non-bcb0126NON-BCB:${compact}52040000530398654${String(amount.length).padStart(2, "0")}${amount}5802BR5918PIXFORGE SIMULATED6007SANDBOX62250521${compact}6304F9A2`;
}

export interface OfflineDemoBundle {
  session: DemoSessionResponse;
  charges: ChargeResponse[];
  deliveries: WebhookDeliveryDetailResponse[];
  events: RealtimeEvent[];
}

export function createOfflineDemoBundle(): OfflineDemoBundle {
  const now = Date.now();
  const wsId = makeUuid("000000000001");
  const endpointId = makeUuid("000000000003");
  const charge1Id = makeUuid("000000000101");
  const charge2Id = makeUuid("000000000102");
  const charge3Id = makeUuid("000000000103");
  const delivery1Id = makeUuid("000000000201");
  const delivery2Id = makeUuid("000000000202");
  const event1Id = makeUuid("000000000301");
  const event2Id = makeUuid("000000000302");

  const tMinus = (sec: number) => new Date(now - sec * 1000).toISOString();
  const tPlus = (sec: number) => new Date(now + sec * 1000).toISOString();

  const session: DemoSessionResponse = {
    workspaceId: wsId,
    apiKey: "sk_test_pixforge_offline_preview_9f3c7e2a",
    expiresAt: tPlus(86_400),
    endpoint: {
      id: endpointId,
      url: "http://127.0.0.1:3333/internal/demo-webhook",
      simulateMode: "FLAKY",
      secret: "whsec_pixforge_preview_8c4e1b9a72f053d1",
    },
  };

  const charge1: ChargeResponse = {
    id: charge1Id,
    workspaceId: wsId,
    externalId: "order_9042",
    amountCents: 14990,
    status: "PAID",
    description: "Assinatura PixForge Pro (Anual)",
    pixEmvPayload: buildSimulatedEmvPreview(charge1Id, 14990),
    metadata: { plan: "pro", source: "workbench-preview" },
    expiresAt: tPlus(1500),
    paidAt: tMinus(42),
    createdAt: tMinus(95),
    updatedAt: tMinus(42),
  };

  const charge2: ChargeResponse = {
    id: charge2Id,
    workspaceId: wsId,
    externalId: "order_9043",
    amountCents: 4990,
    status: "PENDING",
    description: "Recarga de Créditos API",
    pixEmvPayload: buildSimulatedEmvPreview(charge2Id, 4990),
    metadata: { tier: "starter" },
    expiresAt: tPlus(1720),
    paidAt: null,
    createdAt: tMinus(22),
    updatedAt: tMinus(22),
  };

  const charge3: ChargeResponse = {
    id: charge3Id,
    workspaceId: wsId,
    externalId: "order_9038",
    amountCents: 8900,
    status: "EXPIRED",
    description: "Checkout Sessão #881",
    pixEmvPayload: buildSimulatedEmvPreview(charge3Id, 8900),
    metadata: {},
    expiresAt: tMinus(300),
    paidAt: null,
    createdAt: tMinus(2100),
    updatedAt: tMinus(300),
  };

  const ts1 = Math.floor((now - 40_000) / 1000);
  const ts2 = Math.floor((now - 35_000) / 1000);
  const ts3 = Math.floor((now - 25_000) / 1000);

  const delivery1Attempts: WebhookAttemptResponse[] = [
    {
      id: makeUuid("000000000401"),
      deliveryId: delivery1Id,
      attemptNumber: 1,
      httpStatus: 500,
      latencyMs: 38,
      requestHeaders: {
        "Content-Type": "application/json",
        "X-PixForge-Event": "charge.paid",
        "X-PixForge-Delivery-Id": delivery1Id,
        "X-PixForge-Timestamp": String(ts1),
        "X-PixForge-Signature": `t=${ts1},v1=7f8c31a9b2e54d0c19f6a4b3d8e2c710f4a9b6e1c2d3f4a5b6c7d8e9f0a1b2c3`,
      },
      responseBody: '{"error":"Simulated internal server error","mode":"FLAKY"}',
      errorMessage: "Simulated FLAKY failure on attempt 1 (recovers on attempt 3)",
      isManualReplay: false,
      startedAt: tMinus(40),
      completedAt: tMinus(40),
    },
    {
      id: makeUuid("000000000402"),
      deliveryId: delivery1Id,
      attemptNumber: 2,
      httpStatus: null,
      latencyMs: 5000,
      requestHeaders: {
        "Content-Type": "application/json",
        "X-PixForge-Event": "charge.paid",
        "X-PixForge-Delivery-Id": delivery1Id,
        "X-PixForge-Timestamp": String(ts2),
        "X-PixForge-Signature": `t=${ts2},v1=4e2a98d1c7f6b3a058e1c4d9f2a7b8c3d1e0f9a2b4c6d8e0f1a3b5c7d9e1f3a5`,
      },
      responseBody: null,
      errorMessage: "Simulated webhook timeout after 5000ms",
      isManualReplay: false,
      startedAt: tMinus(35),
      completedAt: tMinus(30),
    },
    {
      id: makeUuid("000000000403"),
      deliveryId: delivery1Id,
      attemptNumber: 3,
      httpStatus: 200,
      latencyMs: 16,
      requestHeaders: {
        "Content-Type": "application/json",
        "X-PixForge-Event": "charge.paid",
        "X-PixForge-Delivery-Id": delivery1Id,
        "X-PixForge-Timestamp": String(ts3),
        "X-PixForge-Signature": `t=${ts3},v1=9a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef`,
      },
      responseBody: '{"received":true,"simulated":true,"mode":"FLAKY","recoveredOnAttempt":3}',
      errorMessage: null,
      isManualReplay: false,
      startedAt: tMinus(20),
      completedAt: tMinus(20),
    },
  ];

  const delivery1: WebhookDeliveryDetailResponse = {
    id: delivery1Id,
    eventId: event1Id,
    eventType: "charge.paid",
    endpointId,
    endpointUrl: session.endpoint.url,
    status: "DELIVERED",
    attemptsCount: 3,
    nextRetryAt: null,
    lastAttemptAt: tMinus(20),
    createdAt: tMinus(41),
    payload: {
      eventId: event1Id,
      eventType: "charge.paid",
      workspaceId: wsId,
      charge: charge1,
    },
    attempts: delivery1Attempts,
  };

  const delivery2: WebhookDeliveryDetailResponse = {
    id: delivery2Id,
    eventId: event2Id,
    eventType: "charge.created",
    endpointId,
    endpointUrl: session.endpoint.url,
    status: "DELIVERED",
    attemptsCount: 1,
    nextRetryAt: null,
    lastAttemptAt: tMinus(21),
    createdAt: tMinus(22),
    payload: {
      eventId: event2Id,
      eventType: "charge.created",
      workspaceId: wsId,
      charge: charge2,
    },
    attempts: [
      {
        id: makeUuid("000000000404"),
        deliveryId: delivery2Id,
        attemptNumber: 1,
        httpStatus: 200,
        latencyMs: 14,
        requestHeaders: {
          "Content-Type": "application/json",
          "X-PixForge-Event": "charge.created",
          "X-PixForge-Delivery-Id": delivery2Id,
          "X-PixForge-Timestamp": String(ts3),
          "X-PixForge-Signature": `t=${ts3},v1=2c4e6f8a0b1d3e5f7a9c1e3a5c7e9f1b3d5f7a9c1e3a5c7e9f1b3d5f7a9c1e3a`,
        },
        responseBody: '{"received":true,"simulated":true,"mode":"NONE"}',
        errorMessage: null,
        isManualReplay: false,
        startedAt: tMinus(21),
        completedAt: tMinus(21),
      },
    ],
  };

  const events: RealtimeEvent[] = [
    {
      id: makeUuid("000000000501"),
      type: "webhook.delivered",
      workspaceId: wsId,
      timestamp: tMinus(20),
      data: {
        deliveryId: delivery1Id,
        endpointId,
        eventId: event1Id,
        eventType: "charge.paid",
        status: "DELIVERED",
        attemptsCount: 3,
        nextRetryAt: null,
      },
    },
    {
      id: makeUuid("000000000502"),
      type: "webhook.attempt",
      workspaceId: wsId,
      timestamp: tMinus(20),
      data: {
        deliveryId: delivery1Id,
        endpointId,
        eventId: event1Id,
        eventType: "charge.paid",
        attemptNumber: 3,
        httpStatus: 200,
        latencyMs: 16,
        errorMessage: null,
        isManualReplay: false,
      },
    },
    {
      id: makeUuid("000000000503"),
      type: "charge.created",
      workspaceId: wsId,
      timestamp: tMinus(22),
      data: { charge: charge2 },
    },
    {
      id: makeUuid("000000000504"),
      type: "webhook.attempt",
      workspaceId: wsId,
      timestamp: tMinus(30),
      data: {
        deliveryId: delivery1Id,
        endpointId,
        eventId: event1Id,
        eventType: "charge.paid",
        attemptNumber: 2,
        httpStatus: null,
        latencyMs: 5000,
        errorMessage: "Simulated webhook timeout after 5000ms",
        isManualReplay: false,
      },
    },
    {
      id: makeUuid("000000000505"),
      type: "webhook.failed",
      workspaceId: wsId,
      timestamp: tMinus(40),
      data: {
        deliveryId: delivery1Id,
        endpointId,
        eventId: event1Id,
        eventType: "charge.paid",
        status: "FAILED",
        attemptsCount: 1,
        nextRetryAt: tMinus(35),
      },
    },
    {
      id: makeUuid("000000000506"),
      type: "charge.paid",
      workspaceId: wsId,
      timestamp: tMinus(42),
      data: { charge: charge1 },
    },
  ];

  return {
    session,
    charges: [charge2, charge1, charge3],
    deliveries: [delivery1, delivery2],
    events,
  };
}

export function simulateOfflineAttempt(
  deliveryId: string,
  eventType: string,
  mode: WebhookSimulateMode,
  attemptNumber: number,
  isManualReplay: boolean
): { attempt: WebhookAttemptResponse; ok: boolean } {
  const nowIso = new Date().toISOString();
  const ts = Math.floor(Date.now() / 1000);
  const sigHex = Array.from({ length: 64 }, (_, i) =>
    ((ts + attemptNumber * 17 + i * 31) % 16).toString(16)
  ).join("");

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "PixForge-Webhook/1.0",
    "X-PixForge-Event": eventType,
    "X-PixForge-Delivery-Id": deliveryId,
    "X-PixForge-Timestamp": String(ts),
    "X-PixForge-Signature": `t=${ts},v1=${sigHex}`,
  };

  let ok = true;
  let httpStatus: number | null = 200;
  let latencyMs = 15;
  let responseBody: string | null = '{"received":true,"simulated":true}';
  let errorMessage: string | null = null;

  if (mode === "HTTP_500") {
    ok = false;
    httpStatus = 500;
    latencyMs = 24;
    responseBody = '{"error":"Simulated internal server error","mode":"HTTP_500"}';
    errorMessage = "Simulated HTTP 500 Internal Server Error";
  } else if (mode === "TIMEOUT") {
    ok = false;
    httpStatus = null;
    latencyMs = 5000;
    responseBody = null;
    errorMessage = "Simulated webhook timeout after 5000ms";
  } else if (mode === "FLAKY" && attemptNumber <= 2) {
    ok = false;
    httpStatus = 503;
    latencyMs = 28;
    responseBody = `{"error":"Simulated transient flaky failure","attemptNumber":${attemptNumber}}`;
    errorMessage = `Simulated FLAKY failure on attempt ${attemptNumber} (recovers on attempt 3)`;
  }

  return {
    ok,
    attempt: {
      id: randomBrowserUuid(),
      deliveryId,
      attemptNumber,
      httpStatus,
      latencyMs,
      requestHeaders: headers,
      responseBody,
      errorMessage,
      isManualReplay,
      startedAt: nowIso,
      completedAt: nowIso,
    },
  };
}
