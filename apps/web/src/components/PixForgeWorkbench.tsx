"use client";

import type {
  ChargeResponse,
  CreateChargeInput,
  DemoSessionResponse,
  RealtimeEvent,
  WebhookDeliveryDetailResponse,
  WebhookDeliveryResponse,
  WebhookSimulateMode,
} from "@pixforge/shared";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { AlertCircle, CheckCircle2, WifiOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useEventStream } from "@/hooks/useEventStream";
import {
  API_BASE_URL,
  ApiClientError,
  createCharge,
  createDemoSession,
  getWebhookDeliveryDetail,
  listCharges,
  listWebhookDeliveries,
  listWebhookEndpoints,
  replayWebhookDelivery,
  setRateLimitListener,
  simulatePayCharge,
  updateWebhookEndpoint,
  type RateLimitSnapshot,
} from "@/lib/api";
import {
  buildSimulatedEmvPreview,
  createOfflineDemoBundle,
  randomBrowserUuid,
  simulateOfflineAttempt,
} from "@/lib/offlineMock";
import { ChargesSidebar } from "./ChargesSidebar";
import { CreateChargeModal } from "./CreateChargeModal";
import { DocsModal } from "./DocsModal";
import { HeaderBar } from "./HeaderBar";
import { ObservabilityCenter } from "./ObservabilityCenter";
import { WebhookInspector } from "./WebhookInspector";

const SESSION_STORAGE_KEY = "pixforge.demo.session.v1";

interface ToastMessage {
  id: string;
  tone: "success" | "error";
  text: string;
}

export function PixForgeWorkbench() {
  const [session, setSession] = useState<DemoSessionResponse | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [resettingSession, setResettingSession] = useState(false);

  const [charges, setCharges] = useState<ChargeResponse[]>([]);
  const [selectedChargeId, setSelectedChargeId] = useState<string | null>(null);

  const [deliveries, setDeliveries] = useState<WebhookDeliveryResponse[]>([]);
  const [deliveryDetails, setDeliveryDetails] = useState<
    Record<string, WebhookDeliveryDetailResponse>
  >({});
  const [selectedDeliveryId, setSelectedDeliveryId] = useState<string | null>(null);

  const [simulateMode, setSimulateMode] = useState<WebhookSimulateMode>("NONE");
  const [updatingSimulateMode, setUpdatingSimulateMode] = useState(false);

  const [events, setEvents] = useState<RealtimeEvent[]>([]);
  const [rateLimit, setRateLimit] = useState<RateLimitSnapshot>({
    limit: 120,
    remaining: 120,
    resetEpoch: null,
    degraded: false,
  });

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [creatingCharge, setCreatingCharge] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [payingCharge, setPayingCharge] = useState(false);
  const [replayingDelivery, setReplayingDelivery] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const showToast = useCallback((tone: "success" | "error", text: string) => {
    const id = randomBrowserUuid();
    setToast({ id, tone, text });
    setTimeout(() => {
      setToast((prev) => (prev?.id === id ? null : prev));
    }, 3200);
  }, []);

  useEffect(() => {
    setRateLimitListener((snapshot) => setRateLimit(snapshot));
    return () => setRateLimitListener(null);
  }, []);

  const activateOfflinePreview = useCallback(() => {
    const bundle = createOfflineDemoBundle();
    setOfflineMode(true);
    setSession(bundle.session);
    setCharges(bundle.charges);
    setSelectedChargeId(bundle.charges[0]?.id ?? null);
    setDeliveries(bundle.deliveries);
    const map: Record<string, WebhookDeliveryDetailResponse> = {};
    for (const d of bundle.deliveries) {
      map[d.id] = d;
    }
    setDeliveryDetails(map);
    setSelectedDeliveryId(bundle.deliveries[0]?.id ?? null);
    setSimulateMode(bundle.session.endpoint.simulateMode);
    setEvents(bundle.events);
  }, []);

  const hydrateOnlineWorkspace = useCallback(async (activeSession: DemoSessionResponse) => {
    const [chargesRes, deliveriesRes, endpointsRes] = await Promise.all([
      listCharges(activeSession.apiKey),
      listWebhookDeliveries(activeSession.apiKey),
      listWebhookEndpoints(activeSession.apiKey),
    ]);

    setCharges(chargesRes.data);
    setSelectedChargeId((prev) => prev ?? chargesRes.data[0]?.id ?? null);

    setDeliveries(deliveriesRes.data);
    const firstDeliveryId = deliveriesRes.data[0]?.id ?? null;
    setSelectedDeliveryId((prev) => prev ?? firstDeliveryId);

    const demoEp =
      endpointsRes.find((e) => e.id === activeSession.endpoint.id) ?? endpointsRes[0];
    if (demoEp) {
      setSimulateMode(demoEp.simulateMode);
    }

    if (firstDeliveryId) {
      const detail = await getWebhookDeliveryDetail(
        activeSession.apiKey,
        firstDeliveryId
      );
      setDeliveryDetails((prev) => ({ ...prev, [detail.id]: detail }));
    }
  }, []);

  const bootstrapSession = useCallback(
    async (forceNew = false) => {
      if (forceNew) {
        setResettingSession(true);
      } else {
        setBootstrapping(true);
      }

      try {
        let activeSession: DemoSessionResponse | null = null;

        if (!forceNew && typeof window !== "undefined") {
          const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
          if (raw) {
            try {
              const parsed = JSON.parse(raw) as DemoSessionResponse;
              if (
                parsed?.apiKey?.startsWith("sk_test_") &&
                new Date(parsed.expiresAt).getTime() > Date.now()
              ) {
                activeSession = parsed;
              }
            } catch {
              window.localStorage.removeItem(SESSION_STORAGE_KEY);
            }
          }
        }

        if (activeSession) {
          try {
            setSession(activeSession);
            setOfflineMode(false);
            await hydrateOnlineWorkspace(activeSession);
            return;
          } catch (err) {
            // Saved session invalid/expired on API -> provision fresh session
            if (err instanceof ApiClientError && !err.isNetworkError) {
              activeSession = null;
            } else {
              throw err;
            }
          }
        }

        const fresh = await createDemoSession();
        if (typeof window !== "undefined") {
          window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(fresh));
        }
        setSession(fresh);
        setOfflineMode(false);
        setEvents([]);
        setDeliveryDetails({});
        setSelectedChargeId(null);
        setSelectedDeliveryId(null);
        await hydrateOnlineWorkspace(fresh);
        if (forceNew) {
          showToast("success", "Nova sessão Demo provisionada com sucesso.");
        }
      } catch {
        activateOfflinePreview();
        if (forceNew) {
          showToast("success", "Sessão de pré-visualização offline reiniciada.");
        }
      } finally {
        setBootstrapping(false);
        setResettingSession(false);
      }
    },
    [activateOfflinePreview, hydrateOnlineWorkspace, showToast]
  );

  useEffect(() => {
    void bootstrapSession(false);
  }, [bootstrapSession]);

  const refreshDeliveryDetail = useCallback(
    async (deliveryId: string) => {
      if (offlineMode || !session) return;
      try {
        const detail = await getWebhookDeliveryDetail(session.apiKey, deliveryId);
        setDeliveryDetails((prev) => ({ ...prev, [detail.id]: detail }));
      } catch {
        // Ignore transient refresh failure
      }
    },
    [offlineMode, session]
  );

  // Live SSE Event Handler
  const handleRealtimeEvent = useCallback(
    (event: RealtimeEvent) => {
      setEvents((prev) => {
        if (prev.some((e) => e.id === event.id)) return prev;
        return [event, ...prev].slice(0, 100);
      });

      if (
        event.type === "charge.created" ||
        event.type === "charge.paid" ||
        event.type === "charge.expired"
      ) {
        const incoming = event.data.charge;
        setCharges((prev) => {
          const exists = prev.some((c) => c.id === incoming.id);
          if (exists) {
            return prev.map((c) => (c.id === incoming.id ? incoming : c));
          }
          return [incoming, ...prev];
        });
      }

      if (
        event.type === "webhook.attempt" ||
        event.type === "webhook.delivered" ||
        event.type === "webhook.failed" ||
        event.type === "webhook.dead_letter"
      ) {
        const dlvId = event.data.deliveryId;
        if (!offlineMode && session) {
          void listWebhookDeliveries(session.apiKey)
            .then((res) => {
              setDeliveries(res.data);
              setSelectedDeliveryId((prev) => prev ?? dlvId);
            })
            .catch(() => {});
          void refreshDeliveryDetail(dlvId);
        }
      }
    },
    [offlineMode, refreshDeliveryDetail, session]
  );

  const sseStatus = useEventStream({
    apiKey: session?.apiKey ?? null,
    enabled: Boolean(session?.apiKey) && !offlineMode,
    onEvent: handleRealtimeEvent,
  });

  const handleSelectDelivery = useCallback(
    (deliveryId: string) => {
      setSelectedDeliveryId(deliveryId);
      if (!offlineMode && !deliveryDetails[deliveryId]) {
        void refreshDeliveryDetail(deliveryId);
      }
    },
    [deliveryDetails, offlineMode, refreshDeliveryDetail]
  );

  const handleCreateCharge = useCallback(
    async (input: CreateChargeInput, idempotencyKey: string) => {
      if (!session) return;
      setCreatingCharge(true);
      setCreateError(null);

      try {
        if (offlineMode) {
          const nowIso = new Date().toISOString();
          const newId = randomBrowserUuid();
          const newCharge: ChargeResponse = {
            id: newId,
            workspaceId: session.workspaceId,
            externalId: input.externalId ?? null,
            amountCents: input.amountCents,
            status: "PENDING",
            description: input.description ?? "Cobrança Pix Simulada",
            pixEmvPayload: buildSimulatedEmvPreview(newId, input.amountCents),
            metadata: input.metadata ?? {},
            expiresAt: new Date(
              Date.now() + (input.expiresInSeconds ?? 1800) * 1000
            ).toISOString(),
            paidAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          };

          const dlvId = randomBrowserUuid();
          const evtId = randomBrowserUuid();
          const sim = simulateOfflineAttempt(
            dlvId,
            "charge.created",
            simulateMode,
            1,
            false
          );
          const dlvStatus = sim.ok ? "DELIVERED" : "FAILED";
          const newDelivery: WebhookDeliveryDetailResponse = {
            id: dlvId,
            eventId: evtId,
            eventType: "charge.created",
            endpointId: session.endpoint.id,
            endpointUrl: session.endpoint.url,
            status: dlvStatus,
            attemptsCount: 1,
            nextRetryAt: sim.ok ? null : new Date(Date.now() + 5000).toISOString(),
            lastAttemptAt: nowIso,
            createdAt: nowIso,
            payload: { eventType: "charge.created", charge: newCharge },
            attempts: [sim.attempt],
          };

          setCharges((prev) => [newCharge, ...prev]);
          setSelectedChargeId(newCharge.id);
          setDeliveries((prev) => [newDelivery, ...prev]);
          setDeliveryDetails((prev) => ({ ...prev, [dlvId]: newDelivery }));
          setSelectedDeliveryId(dlvId);
          setRateLimit((prev) => ({
            ...prev,
            remaining: Math.max(0, prev.remaining - 1),
          }));
          setEvents((prev) => [
            {
              id: randomBrowserUuid(),
              type: sim.ok ? "webhook.delivered" : "webhook.failed",
              workspaceId: session.workspaceId,
              timestamp: nowIso,
              data: {
                deliveryId: dlvId,
                endpointId: session.endpoint.id,
                eventId: evtId,
                eventType: "charge.created",
                status: dlvStatus,
                attemptsCount: 1,
                nextRetryAt: newDelivery.nextRetryAt,
              },
            },
            {
              id: randomBrowserUuid(),
              type: "charge.created",
              workspaceId: session.workspaceId,
              timestamp: nowIso,
              data: { charge: newCharge },
            },
            ...prev,
          ]);
          setCreateModalOpen(false);
          showToast("success", "Cobrança Pix simulada criada (modo preview).");
          return;
        }

        const { charge, replayed } = await createCharge(
          session.apiKey,
          input,
          idempotencyKey || undefined
        );
        setCharges((prev) => {
          if (prev.some((c) => c.id === charge.id)) return prev;
          return [charge, ...prev];
        });
        setSelectedChargeId(charge.id);
        setCreateModalOpen(false);
        showToast(
          "success",
          replayed
            ? "Idempotency-Replayed: resposta original reutilizada."
            : "Cobrança Pix criada e evento enviado ao Outbox."
        );
      } catch (err) {
        setCreateError(
          err instanceof Error ? err.message : "Erro ao criar cobrança Pix."
        );
      } finally {
        setCreatingCharge(false);
      }
    },
    [offlineMode, session, showToast, simulateMode]
  );

  const selectedCharge = useMemo(
    () => charges.find((c) => c.id === selectedChargeId) ?? charges[0] ?? null,
    [charges, selectedChargeId]
  );

  const selectedDelivery = useMemo(() => {
    const id = selectedDeliveryId ?? deliveries[0]?.id ?? null;
    if (!id) return null;
    return deliveryDetails[id] ?? null;
  }, [deliveries, deliveryDetails, selectedDeliveryId]);

  const handleSimulatePay = useCallback(async () => {
    if (!session || !selectedCharge || selectedCharge.status !== "PENDING") return;
    setPayingCharge(true);
    try {
      if (offlineMode) {
        const nowIso = new Date().toISOString();
        const paidCharge: ChargeResponse = {
          ...selectedCharge,
          status: "PAID",
          paidAt: nowIso,
          updatedAt: nowIso,
        };
        const dlvId = randomBrowserUuid();
        const evtId = randomBrowserUuid();
        const sim = simulateOfflineAttempt(dlvId, "charge.paid", simulateMode, 1, false);
        const dlvStatus = sim.ok ? "DELIVERED" : "FAILED";
        const newDelivery: WebhookDeliveryDetailResponse = {
          id: dlvId,
          eventId: evtId,
          eventType: "charge.paid",
          endpointId: session.endpoint.id,
          endpointUrl: session.endpoint.url,
          status: dlvStatus,
          attemptsCount: 1,
          nextRetryAt: sim.ok ? null : new Date(Date.now() + 5000).toISOString(),
          lastAttemptAt: nowIso,
          createdAt: nowIso,
          payload: { eventType: "charge.paid", charge: paidCharge },
          attempts: [sim.attempt],
        };

        setCharges((prev) =>
          prev.map((c) => (c.id === paidCharge.id ? paidCharge : c))
        );
        setDeliveries((prev) => [newDelivery, ...prev]);
        setDeliveryDetails((prev) => ({ ...prev, [dlvId]: newDelivery }));
        setSelectedDeliveryId(dlvId);
        setEvents((prev) => [
          {
            id: randomBrowserUuid(),
            type: sim.ok ? "webhook.delivered" : "webhook.failed",
            workspaceId: session.workspaceId,
            timestamp: nowIso,
            data: {
              deliveryId: dlvId,
              endpointId: session.endpoint.id,
              eventId: evtId,
              eventType: "charge.paid",
              status: dlvStatus,
              attemptsCount: 1,
              nextRetryAt: newDelivery.nextRetryAt,
            },
          },
          {
            id: randomBrowserUuid(),
            type: "charge.paid",
            workspaceId: session.workspaceId,
            timestamp: nowIso,
            data: { charge: paidCharge },
          },
          ...prev,
        ]);
        showToast("success", "Pagamento simulado e webhook charge.paid disparado.");
        return;
      }

      const paid = await simulatePayCharge(session.apiKey, selectedCharge.id);
      setCharges((prev) => prev.map((c) => (c.id === paid.id ? paid : c)));
      showToast("success", "Cobrança paga! Outbox despachando webhook charge.paid.");
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Não foi possível simular pagamento."
      );
    } finally {
      setPayingCharge(false);
    }
  }, [offlineMode, selectedCharge, session, showToast, simulateMode]);

  const handleChangeSimulateMode = useCallback(
    async (mode: WebhookSimulateMode) => {
      if (!session || mode === simulateMode) return;
      setUpdatingSimulateMode(true);
      try {
        if (offlineMode) {
          setSimulateMode(mode);
          showToast("success", `Failure Simulator alterado para ${mode}.`);
          return;
        }
        const updated = await updateWebhookEndpoint(
          session.apiKey,
          session.endpoint.id,
          { simulateMode: mode }
        );
        setSimulateMode(updated.simulateMode);
        showToast("success", `Failure Simulator atualizado para ${updated.simulateMode}.`);
      } catch (err) {
        showToast(
          "error",
          err instanceof Error ? err.message : "Falha ao atualizar Failure Mode."
        );
      } finally {
        setUpdatingSimulateMode(false);
      }
    },
    [offlineMode, session, showToast, simulateMode]
  );

  const handleReplayWebhook = useCallback(async () => {
    if (!session || !selectedDelivery) return;
    setReplayingDelivery(true);
    try {
      if (offlineMode) {
        const nextNum = selectedDelivery.attempts.length + 1;
        const sim = simulateOfflineAttempt(
          selectedDelivery.id,
          selectedDelivery.eventType,
          simulateMode,
          nextNum,
          true
        );
        const nowIso = new Date().toISOString();
        const nextStatus = sim.ok
          ? "DELIVERED"
          : selectedDelivery.status === "DEAD_LETTER"
            ? "DEAD_LETTER"
            : "FAILED";

        const updatedDetail: WebhookDeliveryDetailResponse = {
          ...selectedDelivery,
          status: nextStatus,
          attemptsCount: nextNum,
          lastAttemptAt: nowIso,
          nextRetryAt: null,
          attempts: [...selectedDelivery.attempts, sim.attempt],
        };

        setDeliveryDetails((prev) => ({
          ...prev,
          [updatedDetail.id]: updatedDetail,
        }));
        setDeliveries((prev) =>
          prev.map((d) => (d.id === updatedDetail.id ? updatedDetail : d))
        );
        setEvents((prev) => [
          {
            id: randomBrowserUuid(),
            type: sim.ok ? "webhook.delivered" : "webhook.failed",
            workspaceId: session.workspaceId,
            timestamp: nowIso,
            data: {
              deliveryId: updatedDetail.id,
              endpointId: updatedDetail.endpointId,
              eventId: updatedDetail.eventId,
              eventType: updatedDetail.eventType,
              status: nextStatus,
              attemptsCount: nextNum,
              nextRetryAt: null,
            },
          },
          {
            id: randomBrowserUuid(),
            type: "webhook.attempt",
            workspaceId: session.workspaceId,
            timestamp: nowIso,
            data: {
              deliveryId: updatedDetail.id,
              endpointId: updatedDetail.endpointId,
              eventId: updatedDetail.eventId,
              eventType: updatedDetail.eventType,
              attemptNumber: nextNum,
              httpStatus: sim.attempt.httpStatus,
              latencyMs: sim.attempt.latencyMs,
              errorMessage: sim.attempt.errorMessage,
              isManualReplay: true,
            },
          },
          ...prev,
        ]);
        showToast(
          sim.ok ? "success" : "error",
          sim.ok
            ? `Manual replay #${nextNum} entregue com HTTP 200.`
            : `Manual replay #${nextNum} falhou (${sim.attempt.httpStatus ?? "TIMEOUT"}).`
        );
        return;
      }

      const res = await replayWebhookDelivery(session.apiKey, selectedDelivery.id);
      showToast("success", `Replay enfileirado (job ${res.jobId}).`);
      setTimeout(() => void refreshDeliveryDetail(selectedDelivery.id), 600);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Erro ao enfileirar replay."
      );
    } finally {
      setReplayingDelivery(false);
    }
  }, [offlineMode, refreshDeliveryDetail, selectedDelivery, session, showToast, simulateMode]);

  const handleExportEvents = useCallback(() => {
    const blob = new Blob([JSON.stringify(events, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `pixforge-events-${Date.now()}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }, [events]);

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex min-h-screen flex-col bg-[#090D16] text-slate-200">
        <HeaderBar
          apiKey={session?.apiKey ?? null}
          rateLimit={rateLimit}
          sseStatus={sseStatus}
          offlineMode={offlineMode}
          resettingSession={resettingSession}
          onResetSession={() => void bootstrapSession(true)}
          onOpenDocs={() => setDocsOpen(true)}
        />

        {/* Graceful Offline Fallback Banner */}
        <AnimatePresence>
          {offlineMode && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
              className="border-b border-amber-500/25 bg-amber-500/10"
            >
              <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs text-amber-200 lg:px-6">
                <div className="flex items-center gap-2">
                  <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span>
                    API local (<code className="font-mono">{API_BASE_URL}</code>) não
                    detectada — executando em <strong>modo pré-visualização interativo</strong>.
                    Inicie o backend com <code className="font-mono">pnpm dev:api</code> e clique em reconectar.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void bootstrapSession(true)}
                  className="rounded-md border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 font-mono text-[11px] font-medium text-amber-200 hover:bg-amber-500/25"
                >
                  Tentar reconectar
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Main 3-Column Workbench */}
        <main className="mx-auto w-full max-w-[1680px] flex-1 p-4 lg:px-6">
          {bootstrapping ? (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="h-96 animate-pulse rounded-xl border border-[#1E293B] bg-[#0F172A]/40 lg:col-span-3" />
              <div className="h-96 animate-pulse rounded-xl border border-[#1E293B] bg-[#0F172A]/40 lg:col-span-5" />
              <div className="h-96 animate-pulse rounded-xl border border-[#1E293B] bg-[#0F172A]/40 lg:col-span-4" />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="lg:col-span-3">
                <ChargesSidebar
                  charges={charges}
                  selectedChargeId={selectedCharge?.id ?? null}
                  onSelectCharge={(id) => setSelectedChargeId(id)}
                  onOpenCreateModal={() => {
                    setCreateError(null);
                    setCreateModalOpen(true);
                  }}
                />
              </div>

              <div className="lg:col-span-5">
                <ObservabilityCenter
                  charges={charges}
                  deliveries={deliveries}
                  selectedDelivery={selectedDelivery}
                  simulateMode={simulateMode}
                  updatingSimulateMode={updatingSimulateMode}
                  events={events}
                  onSelectDelivery={handleSelectDelivery}
                  onChangeSimulateMode={(mode) => void handleChangeSimulateMode(mode)}
                  onExportEvents={handleExportEvents}
                />
              </div>

              <div className="lg:col-span-4">
                <WebhookInspector
                  apiKey={session?.apiKey ?? null}
                  webhookSecret={session?.endpoint.secret ?? null}
                  selectedCharge={selectedCharge}
                  selectedDelivery={selectedDelivery}
                  payingCharge={payingCharge}
                  replayingDelivery={replayingDelivery}
                  onSimulatePay={() => void handleSimulatePay()}
                  onReplayWebhook={() => void handleReplayWebhook()}
                />
              </div>
            </div>
          )}
        </main>

        {/* Modals */}
        <CreateChargeModal
          open={createModalOpen}
          submitting={creatingCharge}
          errorMessage={createError}
          onClose={() => setCreateModalOpen(false)}
          onSubmit={handleCreateCharge}
        />

        <DocsModal open={docsOpen} onClose={() => setDocsOpen(false)} />

        {/* Subtle Floating Toast */}
        <AnimatePresence>
          {toast && (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
              className={`fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs font-medium shadow-xl backdrop-blur-md ${
                toast.tone === "success"
                  ? "border-emerald-500/35 bg-[#0B111E]/95 text-emerald-200"
                  : "border-red-500/35 bg-[#0B111E]/95 text-red-200"
              }`}
            >
              {toast.tone === "success" ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : (
                <AlertCircle className="h-4 w-4 text-red-400" />
              )}
              <span>{toast.text}</span>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
