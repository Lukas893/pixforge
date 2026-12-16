"use client";

import type {
  ChargeResponse,
  RealtimeEvent,
  WebhookAttemptResponse,
  WebhookDeliveryDetailResponse,
  WebhookDeliveryResponse,
  WebhookSimulateMode,
} from "@pixforge/shared";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Download,
  Gauge,
  Radio,
  RotateCcw,
  Sliders,
  XCircle,
} from "lucide-react";
import { formatClockTime, shortId } from "@/lib/format";

const FAILURE_MODES: Array<{
  mode: WebhookSimulateMode;
  label: string;
  hint: string;
}> = [
  { mode: "NONE", label: "NONE", hint: "200 OK" },
  { mode: "HTTP_500", label: "500", hint: "HTTP 500" },
  { mode: "TIMEOUT", label: "TIMEOUT", hint: "5s timeout" },
  { mode: "FLAKY", label: "FLAKY", hint: "2x fail → OK" },
];

const DELIVERY_STATUS_STYLE: Record<string, string> = {
  DELIVERED: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  FAILED: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  PENDING: "border-cyan-500/30 bg-cyan-500/10 text-cyan-300",
  DEAD_LETTER: "border-red-500/30 bg-red-500/10 text-red-300",
};

const EVENT_BADGE_STYLE: Record<string, string> = {
  "charge.created": "border-cyan-500/30 bg-cyan-500/10 text-cyan-300",
  "charge.paid": "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  "charge.expired": "border-slate-600/40 bg-slate-800 text-slate-400",
  "webhook.attempt": "border-slate-600/50 bg-slate-800/80 text-slate-300",
  "webhook.delivered": "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  "webhook.failed": "border-amber-500/30 bg-amber-500/10 text-amber-300",
  "webhook.dead_letter": "border-red-500/30 bg-red-500/10 text-red-300",
};

function getAttemptTone(attempt: WebhookAttemptResponse) {
  if (attempt.httpStatus !== null && attempt.httpStatus >= 200 && attempt.httpStatus < 300) {
    return {
      border: "border-emerald-500/40 bg-emerald-500/10",
      badge: "text-emerald-300",
      bar: "bg-emerald-400",
      label: `HTTP ${attempt.httpStatus}`,
      Icon: CheckCircle2,
    };
  }
  if (attempt.httpStatus === null) {
    return {
      border: "border-amber-500/40 bg-amber-500/10",
      badge: "text-amber-300",
      bar: "bg-amber-400",
      label: "TIMEOUT",
      Icon: Clock,
    };
  }
  return {
    border: "border-red-500/40 bg-red-500/10",
    badge: "text-red-300",
    bar: "bg-red-400",
    label: `HTTP ${attempt.httpStatus}`,
    Icon: XCircle,
  };
}

function formatBackoffLabel(attemptNumber: number): string {
  const seconds = 5 * Math.pow(2, Math.max(0, attemptNumber - 1));
  return `${seconds}s`;
}

function summarizeRealtimeEvent(event: RealtimeEvent): string {
  switch (event.type) {
    case "charge.created":
    case "charge.paid":
    case "charge.expired":
      return `chg_${shortId(event.data.charge.id)} · ${(event.data.charge.amountCents / 100).toFixed(2)} BRL`;
    case "webhook.attempt":
      return `dlv_${shortId(event.data.deliveryId)} · #${event.data.attemptNumber} · ${
        event.data.httpStatus ? `HTTP ${event.data.httpStatus}` : "TIMEOUT"
      }${event.data.latencyMs !== null ? ` (${event.data.latencyMs}ms)` : ""}${
        event.data.isManualReplay ? " · REPLAY" : ""
      }`;
    case "webhook.delivered":
    case "webhook.failed":
    case "webhook.dead_letter":
      return `dlv_${shortId(event.data.deliveryId)} · ${event.data.eventType} → ${event.data.status} (${event.data.attemptsCount}x)`;
  }
}

interface ObservabilityCenterProps {
  charges: ChargeResponse[];
  deliveries: WebhookDeliveryResponse[];
  selectedDelivery: WebhookDeliveryDetailResponse | null;
  simulateMode: WebhookSimulateMode;
  updatingSimulateMode: boolean;
  events: RealtimeEvent[];
  onSelectDelivery: (deliveryId: string) => void;
  onChangeSimulateMode: (mode: WebhookSimulateMode) => void;
  onExportEvents: () => void;
}

export function ObservabilityCenter({
  charges,
  deliveries,
  selectedDelivery,
  simulateMode,
  updatingSimulateMode,
  events,
  onSelectDelivery,
  onChangeSimulateMode,
  onExportEvents,
}: ObservabilityCenterProps) {
  const paidCount = charges.filter((c) => c.status === "PAID").length;
  const deliveredCount = deliveries.filter((d) => d.status === "DELIVERED").length;
  const deliveryRate =
    deliveries.length > 0 ? Math.round((deliveredCount / deliveries.length) * 100) : 100;

  const attemptLatencies = (selectedDelivery?.attempts ?? [])
    .map((a) => a.latencyMs)
    .filter((v): v is number => typeof v === "number");
  const avgLatencyMs =
    attemptLatencies.length > 0
      ? Math.round(
          attemptLatencies.reduce((sum, v) => sum + v, 0) / attemptLatencies.length
        )
      : 0;

  return (
    <section className="flex flex-col gap-3.5 lg:h-[calc(100vh-7.5rem)] lg:overflow-y-auto lg:pr-0.5">
      {/* 3 Aligned KPI Cards + Full-Width Failure Mode Simulator */}
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-[#1E293B] bg-[#0F172A]/60 p-3.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
              <span>Total Charges</span>
              <Activity className="h-3.5 w-3.5 text-cyan-400" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="font-mono text-xl font-semibold tabular-nums text-slate-100">
                {charges.length}
              </span>
              <span className="font-mono text-[11px] text-emerald-400">
                {paidCount} paid
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-[#1E293B] bg-[#0F172A]/60 p-3.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
              <span>Delivery Rate</span>
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="font-mono text-xl font-semibold tabular-nums text-slate-100">
                {deliveryRate}%
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                {deliveredCount}/{deliveries.length}
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-[#1E293B] bg-[#0F172A]/60 p-3.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
              <span>Avg Latency</span>
              <Gauge className="h-3.5 w-3.5 text-amber-400" />
            </div>
            <div className="mt-2 flex items-baseline gap-1.5">
              <span className="font-mono text-xl font-semibold tabular-nums text-slate-100">
                {avgLatencyMs}
              </span>
              <span className="font-mono text-xs text-slate-400">ms</span>
            </div>
          </div>
        </div>

        {/* Failure Mode Simulator Selector */}
        <div className="flex flex-col gap-2 rounded-xl border border-[#1E293B] bg-[#0F172A]/60 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2 text-[11px] font-medium text-slate-400">
            <Sliders className="h-3.5 w-3.5 text-cyan-400" />
            <span>Failure Mode Simulator</span>
            {updatingSimulateMode && (
              <span className="font-mono text-[10px] text-cyan-400">saving...</span>
            )}
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {FAILURE_MODES.map(({ mode, label, hint }) => {
              const active = simulateMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  disabled={updatingSimulateMode}
                  onClick={() => onChangeSimulateMode(mode)}
                  title={`Simular modo ${mode} (${hint})`}
                  className={`whitespace-nowrap rounded-md border px-2.5 py-1 font-mono text-[10px] font-semibold transition-colors active:scale-[0.97] ${
                    active
                      ? mode === "NONE"
                        ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                        : mode === "FLAKY"
                          ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                          : "border-red-500/50 bg-red-500/15 text-red-300"
                      : "border-[#1E293B] bg-[#090D16] text-slate-400 hover:border-slate-700 hover:text-slate-200"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Webhook Retry Timeline */}
      <div className="rounded-xl border border-[#1E293B] bg-[#0F172A]/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                Webhook Retry Timeline
              </h2>
              {selectedDelivery && (
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                    DELIVERY_STATUS_STYLE[selectedDelivery.status] ??
                    "border-slate-700 text-slate-300"
                  }`}
                >
                  {selectedDelivery.status}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Trace individual de <span className="font-mono text-slate-300">webhook_attempts</span> com backoff exponencial (5s → 10s → 20s → 40s)
            </p>
          </div>

          {deliveries.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {deliveries.slice(0, 4).map((dlv) => {
                const active = dlv.id === selectedDelivery?.id;
                return (
                  <button
                    key={dlv.id}
                    type="button"
                    onClick={() => onSelectDelivery(dlv.id)}
                    className={`rounded-md border px-2 py-1 font-mono text-[10px] transition-colors ${
                      active
                        ? "border-cyan-500/50 bg-cyan-500/10 text-cyan-300"
                        : "border-[#1E293B] bg-[#090D16] text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {dlv.eventType} · {shortId(dlv.id)}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Horizontal Trace Visualization */}
        <div className="mt-4">
          {!selectedDelivery || selectedDelivery.attempts.length === 0 ? (
            <div className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-[#1E293B] bg-[#090D16]/60 py-8 text-xs text-slate-500">
              <AlertTriangle className="h-4 w-4 text-slate-500" />
              <span>
                Nenhuma tentativa registrada ainda. Crie ou pague uma cobrança para disparar webhooks.
              </span>
            </div>
          ) : (
            <div className="overflow-x-auto pb-1">
              <div className="flex min-w-max items-stretch gap-2">
                <AnimatePresence initial={false}>
                  {selectedDelivery.attempts.map((attempt, index) => {
                    const tone = getAttemptTone(attempt);
                    const StatusIcon = tone.Icon;
                    const hasNext = index < selectedDelivery.attempts.length - 1;
                    const latencyRatio = Math.min(
                      1,
                      Math.max(0.08, (attempt.latencyMs ?? 50) / 5000)
                    );

                    return (
                      <div key={attempt.id} className="flex items-center gap-2">
                        <motion.div
                          initial={{ opacity: 0, scale: 0.95, y: 6 }}
                          animate={{ opacity: 1, scale: 1, y: 0 }}
                          transition={{
                            duration: 0.22,
                            delay: Math.min(index * 0.05, 0.25),
                            ease: [0.23, 1, 0.32, 1],
                          }}
                          className={`w-48 rounded-lg border p-3 ${tone.border}`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-mono text-[11px] font-semibold text-slate-200">
                              Attempt #{attempt.attemptNumber}
                            </span>
                            {attempt.isManualReplay && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-cyan-500/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-cyan-300">
                                <RotateCcw className="h-2.5 w-2.5" />
                                REPLAY
                              </span>
                            )}
                          </div>

                          <div className="mt-2 flex items-center justify-between">
                            <span
                              className={`inline-flex items-center gap-1 font-mono text-xs font-semibold ${tone.badge}`}
                            >
                              <StatusIcon className="h-3.5 w-3.5" />
                              {tone.label}
                            </span>
                            <span className="font-mono text-[11px] tabular-nums text-slate-300">
                              {attempt.latencyMs ?? 0}ms
                            </span>
                          </div>

                          {/* Trace latency bar */}
                          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-900/80">
                            <motion.div
                              className={`h-full origin-left rounded-full ${tone.bar}`}
                              initial={{ scaleX: 0 }}
                              animate={{ scaleX: latencyRatio }}
                              transition={{
                                duration: 0.35,
                                ease: [0.23, 1, 0.32, 1],
                              }}
                            />
                          </div>

                          <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-slate-400">
                            <span>{formatClockTime(attempt.startedAt)}</span>
                            <span className="truncate pl-2 text-right">
                              {attempt.errorMessage ? "failed" : "2xx ok"}
                            </span>
                          </div>
                        </motion.div>

                        {hasNext && (
                          <div className="flex flex-col items-center gap-0.5 px-0.5 text-slate-500">
                            <span className="rounded bg-[#090D16] px-1.5 py-0.5 font-mono text-[9px] text-slate-400">
                              +{formatBackoffLabel(attempt.attemptNumber)}
                            </span>
                            <ArrowRight className="h-3.5 w-3.5 text-slate-600" />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </AnimatePresence>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Live Event Stream (SSE) */}
      <div className="flex flex-1 flex-col rounded-xl border border-[#1E293B] bg-[#0F172A]/60">
        <div className="flex items-center justify-between border-b border-[#1E293B] px-4 py-3">
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-cyan-400" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Live Event Stream (SSE)
            </h2>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-400">
              {events.length}
            </span>
          </div>

          <button
            type="button"
            onClick={onExportEvents}
            disabled={events.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E293B] bg-[#090D16] px-2.5 py-1 text-[11px] font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-slate-100 active:scale-[0.98] disabled:opacity-40"
          >
            <Download className="h-3 w-3 text-cyan-400" />
            <span>Exportar JSON</span>
          </button>
        </div>

        <div className="max-h-72 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
          {events.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">
              Aguardando eventos em tempo real no canal do workspace...
            </div>
          ) : (
            <table className="w-full table-fixed border-collapse text-left">
              <thead className="sticky top-0 bg-[#0B111E] text-[10px] uppercase tracking-wider text-slate-500">
                <tr className="border-b border-[#1E293B]">
                  <th className="w-[72px] py-2 pl-3.5 pr-2 font-medium">Hora</th>
                  <th className="w-[144px] px-2 py-2 font-medium">Evento</th>
                  <th className="min-w-0 py-2 pl-2 pr-3.5 font-medium">Detalhe</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B]/60 font-mono text-[11px]">
                <AnimatePresence initial={false}>
                  {events.map((event) => {
                    const summary = summarizeRealtimeEvent(event);
                    return (
                      <motion.tr
                        key={event.id}
                        initial={{ opacity: 0, backgroundColor: "rgba(6,182,212,0.12)" }}
                        animate={{ opacity: 1, backgroundColor: "rgba(6,182,212,0)" }}
                        transition={{ duration: 0.45, ease: [0.23, 1, 0.32, 1] }}
                        className="hover:bg-[#0B111E]/70"
                      >
                        <td className="whitespace-nowrap py-2 pl-3.5 pr-2 tabular-nums text-slate-500">
                          {formatClockTime(event.timestamp)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2">
                          <span
                            className={`inline-flex max-w-full truncate rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                              EVENT_BADGE_STYLE[event.type] ??
                              "border-slate-700 text-slate-300"
                            }`}
                          >
                            {event.type}
                          </span>
                        </td>
                        <td
                          className="min-w-0 py-2 pl-2 pr-3.5 text-slate-300"
                          title={summary}
                        >
                          <div className="min-w-0 truncate">{summary}</div>
                        </td>
                      </motion.tr>
                    );
                  })}
                </AnimatePresence>
              </tbody>
            </table>
          )}
        </div>
      </div>
    </section>
  );
}
