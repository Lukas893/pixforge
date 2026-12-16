"use client";

import type {
  ChargeResponse,
  WebhookDeliveryDetailResponse,
} from "@pixforge/shared";
import { motion } from "framer-motion";
import {
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Eye,
  EyeOff,
  Lock,
  Play,
  RotateCcw,
  Terminal,
} from "lucide-react";
import { useMemo, useState } from "react";
import { API_BASE_URL } from "@/lib/api";
import { generateIdempotencyKey, maskSecret } from "@/lib/format";
import { JsonSyntaxBlock } from "./JsonSyntaxBlock";

type InspectorTab = "payload" | "hmac" | "curl";
type CurlPreset = "create" | "pay" | "replay";

const TABS: Array<{ id: InspectorTab; label: string; icon: typeof Code2 }> = [
  { id: "payload", label: "JSON Payload", icon: Code2 },
  { id: "hmac", label: "HMAC", icon: Lock },
  { id: "curl", label: "cURL", icon: Terminal },
];

interface WebhookInspectorProps {
  apiKey: string | null;
  webhookSecret: string | null;
  selectedCharge: ChargeResponse | null;
  selectedDelivery: WebhookDeliveryDetailResponse | null;
  payingCharge: boolean;
  replayingDelivery: boolean;
  onSimulatePay: () => void;
  onReplayWebhook: () => void;
}

export function WebhookInspector({
  apiKey,
  webhookSecret,
  selectedCharge,
  selectedDelivery,
  payingCharge,
  replayingDelivery,
  onSimulatePay,
  onReplayWebhook,
}: WebhookInspectorProps) {
  const [activeTab, setActiveTab] = useState<InspectorTab>("payload");
  const [curlPreset, setCurlPreset] = useState<CurlPreset>("create");
  const [revealSecret, setRevealSecret] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [curlIdempotencyKey] = useState(() => generateIdempotencyKey());

  const latestAttempt = useMemo(() => {
    if (!selectedDelivery || selectedDelivery.attempts.length === 0) return null;
    return selectedDelivery.attempts[selectedDelivery.attempts.length - 1] ?? null;
  }, [selectedDelivery]);

  const timestampHeader =
    latestAttempt?.requestHeaders["X-PixForge-Timestamp"] ?? "1797450000";
  const signatureHeader =
    latestAttempt?.requestHeaders["X-PixForge-Signature"] ??
    "t=1797450000,v1=awaiting_webhook_delivery_attempt";

  const payloadObject = useMemo(() => {
    if (selectedDelivery) {
      return {
        deliveryId: selectedDelivery.id,
        eventType: selectedDelivery.eventType,
        status: selectedDelivery.status,
        endpointUrl: selectedDelivery.endpointUrl,
        payload: selectedDelivery.payload,
        latestAttempt: latestAttempt
          ? {
              attemptNumber: latestAttempt.attemptNumber,
              httpStatus: latestAttempt.httpStatus,
              latencyMs: latestAttempt.latencyMs,
              isManualReplay: latestAttempt.isManualReplay,
              responseBody: latestAttempt.responseBody,
              errorMessage: latestAttempt.errorMessage,
            }
          : null,
      };
    }
    if (selectedCharge) {
      return selectedCharge;
    }
    return { message: "Selecione uma cobrança ou entrega de webhook para inspecionar." };
  }, [selectedCharge, selectedDelivery, latestAttempt]);

  const curlCommand = useMemo(() => {
    const keyDisplay = apiKey ?? "sk_test_your_session_key";
    if (curlPreset === "pay") {
      const chargeId = selectedCharge?.id ?? "<CHARGE_ID>";
      return [
        `curl -X POST "${API_BASE_URL}/v1/sandbox/charges/${chargeId}/pay" \\`,
        `  -H "Authorization: Bearer ${keyDisplay}"`,
      ].join("\n");
    }

    if (curlPreset === "replay") {
      const deliveryId = selectedDelivery?.id ?? "<DELIVERY_ID>";
      return [
        `curl -X POST "${API_BASE_URL}/v1/webhooks/deliveries/${deliveryId}/replay" \\`,
        `  -H "Authorization: Bearer ${keyDisplay}"`,
      ].join("\n");
    }

    return [
      `curl -X POST "${API_BASE_URL}/v1/charges" \\`,
      `  -H "Authorization: Bearer ${keyDisplay}" \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -H "Idempotency-Key: ${curlIdempotencyKey}" \\`,
      `  -d '{"amountCents":4990,"description":"Pix Sandbox","externalId":"order_01"}'`,
    ].join("\n");
  }, [apiKey, curlPreset, selectedCharge?.id, selectedDelivery?.id, curlIdempotencyKey]);

  const copyText = async (tag: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(tag);
      setTimeout(() => setCopiedKey((prev) => (prev === tag ? null : prev)), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  const canPay = selectedCharge?.status === "PENDING" && !payingCharge;
  const canReplay = Boolean(selectedDelivery) && !replayingDelivery;

  return (
    <aside className="flex flex-col overflow-hidden rounded-xl border border-[#1E293B] bg-[#0F172A]/60 lg:h-[calc(100vh-7.5rem)]">
      {/* Header + Animated Tabs */}
      <div className="border-b border-[#1E293B] px-4 pt-3.5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Webhook Inspector
          </h2>
          {selectedCharge && (
            <span className="font-mono text-[10px] text-slate-500">
              {selectedCharge.status}
            </span>
          )}
        </div>

        <div className="relative flex items-center gap-1">
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`relative flex items-center gap-1.5 px-3 py-2 text-xs font-medium transition-colors ${
                  active ? "text-cyan-300" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
                {active && (
                  <motion.div
                    layoutId="inspector-tab-indicator"
                    transition={{ type: "spring", stiffness: 420, damping: 32 }}
                    className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-cyan-400"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {activeTab === "payload" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-slate-400">
                {selectedDelivery ? "Webhook Event Envelope" : "Charge Payload"}
              </span>
              <button
                type="button"
                onClick={() =>
                  copyText("json", JSON.stringify(payloadObject, null, 2))
                }
                className="inline-flex items-center gap-1 rounded-md border border-[#1E293B] bg-[#090D16] px-2 py-1 font-mono text-[10px] text-slate-300 hover:border-slate-700 hover:text-slate-100"
              >
                {copiedKey === "json" ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" /> Copiado
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" /> Copiar JSON
                  </>
                )}
              </button>
            </div>

            <JsonSyntaxBlock data={payloadObject} />

            {selectedCharge && (
              <div className="rounded-lg border border-[#1E293B] bg-[#090D16] p-3">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-cyan-400">
                    EMV Payload (Simulado · Não-BCB)
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText("emv", selectedCharge.pixEmvPayload)}
                    className="inline-flex items-center gap-1 font-mono text-[10px] text-slate-400 hover:text-slate-200"
                  >
                    {copiedKey === "emv" ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" /> Copiado
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" /> Copiar
                      </>
                    )}
                  </button>
                </div>
                <p className="break-all font-mono text-[11px] leading-relaxed text-slate-400">
                  {selectedCharge.pixEmvPayload}
                </p>
              </div>
            )}
          </div>
        )}

        {activeTab === "hmac" && (
          <div className="space-y-3.5">
            <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3">
              <div className="flex items-center gap-2 text-xs font-medium text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                <span>Assinatura HMAC-SHA256 com proteção anti-replay</span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                Cada entrega assina{" "}
                <code className="font-mono text-slate-200">
                  `${"{timestamp}.${rawBody}"}`
                </code>{" "}
                usando o segredo do endpoint cifrado em repouso com AES-256-GCM.
              </p>
            </div>

            <div className="space-y-2">
              <div className="rounded-lg border border-[#1E293B] bg-[#090D16] p-3">
                <span className="block font-mono text-[10px] uppercase tracking-wider text-slate-500">
                  X-PixForge-Timestamp
                </span>
                <p className="mt-1 font-mono text-xs tabular-nums text-cyan-300">
                  {timestampHeader}
                </p>
              </div>

              <div className="rounded-lg border border-[#1E293B] bg-[#090D16] p-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
                    X-PixForge-Signature
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText("sig", signatureHeader)}
                    className="inline-flex items-center gap-1 font-mono text-[10px] text-slate-400 hover:text-slate-200"
                  >
                    {copiedKey === "sig" ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    Copiar
                  </button>
                </div>
                <p className="mt-1 break-all font-mono text-[11px] text-emerald-300">
                  {signatureHeader}
                </p>
              </div>

              <div className="rounded-lg border border-[#1E293B] bg-[#090D16] p-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
                    Endpoint Signing Secret
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setRevealSecret((v) => !v)}
                      className="text-slate-400 hover:text-slate-200"
                      aria-label="Alternar visibilidade do segredo"
                    >
                      {revealSecret ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                    {webhookSecret && (
                      <button
                        type="button"
                        onClick={() => copyText("secret", webhookSecret)}
                        className="text-slate-400 hover:text-slate-200"
                        aria-label="Copiar segredo"
                      >
                        {copiedKey === "secret" ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
                <p className="mt-1 break-all font-mono text-[11px] text-amber-300">
                  {webhookSecret
                    ? revealSecret
                      ? webhookSecret
                      : maskSecret(webhookSecret, 10, 4)
                    : "Disponível apenas ao criar a sessão/endpoint"}
                </p>
              </div>
            </div>

            <div className="rounded-lg border border-[#1E293B] bg-[#090D16] p-3">
              <span className="mb-1.5 block font-mono text-[10px] uppercase tracking-wider text-slate-500">
                Verificação (Node.js · timingSafeEqual)
              </span>
              <pre className="overflow-x-auto font-mono text-[11px] leading-relaxed text-slate-300">
{`const expected = crypto
  .createHmac("sha256", secret)
  .update(\`\${ts}.\${rawBody}\`)
  .digest("hex");
crypto.timingSafeEqual(
  Buffer.from(expected, "hex"),
  Buffer.from(v1, "hex")
);`}
              </pre>
            </div>
          </div>
        )}

        {activeTab === "curl" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: "create", label: "Criar Pix" },
                    { id: "pay", label: "Pagar" },
                    { id: "replay", label: "Replay" },
                  ] as const
                ).map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setCurlPreset(preset.id)}
                    className={`rounded-md px-2 py-1 font-mono text-[10px] font-medium transition-colors ${
                      curlPreset === preset.id
                        ? "bg-slate-800 text-cyan-300"
                        : "text-slate-500 hover:text-slate-300"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => copyText("curl", curlCommand)}
                className="inline-flex items-center gap-1 rounded-md border border-[#1E293B] bg-[#090D16] px-2 py-1 font-mono text-[10px] text-slate-300 hover:border-slate-700 hover:text-slate-100"
              >
                {copiedKey === "curl" ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" /> Copiado
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" /> Copiar cURL
                  </>
                )}
              </button>
            </div>

            <pre className="overflow-x-auto rounded-lg border border-[#1E293B] bg-[#090D16] p-3.5 font-mono text-[11px] leading-relaxed text-cyan-200">
              <code>{curlCommand}</code>
            </pre>

            <p className="text-[11px] leading-relaxed text-slate-500">
              Pré-preenchido com a <code className="font-mono text-slate-300">sk_test_...</code> e{" "}
              <code className="font-mono text-slate-300">Idempotency-Key</code> da sua sessão atual.
            </p>
          </div>
        )}
      </div>

      {/* Fixed Action Footer */}
      <div className="border-t border-[#1E293B] bg-[#0B111E] p-3.5">
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={!canPay}
            onClick={onSimulatePay}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            <span>{payingCharge ? "Pagando..." : "Simular Pagamento"}</span>
          </button>

          <button
            type="button"
            disabled={!canReplay}
            onClick={onReplayWebhook}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-2.5 text-xs font-semibold text-cyan-300 transition-colors hover:bg-cyan-500/20 active:scale-[0.98] disabled:cursor-not-allowed disabled:border-[#1E293B] disabled:bg-slate-900 disabled:text-slate-500"
          >
            <RotateCcw
              className={`h-3.5 w-3.5 ${replayingDelivery ? "animate-spin" : ""}`}
            />
            <span>{replayingDelivery ? "Enviando..." : "Replay Webhook"}</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
