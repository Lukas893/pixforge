"use client";

import { AnimatePresence, motion } from "framer-motion";
import { ShieldAlert, X } from "lucide-react";
import { useEffect } from "react";
import { API_BASE_URL } from "@/lib/api";

const ENDPOINTS = [
  { method: "POST", path: "/v1/demo/session", desc: "Provisiona workspace efémero (+24h), API Key sk_test_ e endpoint demo." },
  { method: "POST", path: "/v1/charges", desc: "Cria cobrança Pix simulada + charge_events + outbox_events na mesma transação (aceita Idempotency-Key)." },
  { method: "GET", path: "/v1/charges", desc: "Lista cobranças do workspace filtráveis por status (PENDING, PAID, EXPIRED)." },
  { method: "POST", path: "/v1/sandbox/charges/:id/pay", desc: "Simula pagamento atômico via SELECT ... FOR UPDATE e dispara charge.paid." },
  { method: "GET/POST", path: "/v1/webhooks/endpoints", desc: "Gerencia endpoints de webhook com proteção SSRF e segredo cifrado AES-256-GCM." },
  { method: "PATCH", path: "/v1/webhooks/endpoints/:id", desc: "Altera isActive e simulateMode (NONE, HTTP_500, TIMEOUT, FLAKY)." },
  { method: "GET", path: "/v1/webhooks/deliveries/:id", desc: "Retorna detalhe da entrega + lista ordenada de webhook_attempts." },
  { method: "POST", path: "/v1/webhooks/deliveries/:id/replay", desc: "Reexecuta entrega manualmente (is_manual_replay: true) preservando histórico." },
  { method: "GET", path: "/v1/events/stream?apiKey=...", desc: "Stream SSE (Redis Pub/Sub) com eventos em tempo real e heartbeat a cada 25s." },
];

export function DocsModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="docs-modal-title"
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="relative z-10 flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[#1E293B] bg-[#0B111E] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#1E293B] px-5 py-3.5">
              <div>
                <h3 id="docs-modal-title" className="text-sm font-semibold text-slate-100">
                  PixForge REST &amp; SSE API Reference
                </h3>
                <p className="font-mono text-[11px] text-cyan-400">
                  Base URL: {API_BASE_URL}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                aria-label="Fechar documentação"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 overflow-y-auto p-5">
              <div className="flex items-start gap-2.5 rounded-lg border border-cyan-500/25 bg-cyan-500/5 p-3 text-xs text-cyan-200/90">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-cyan-400" />
                <div>
                  <strong>Ambiente Sandbox (Não-BCB):</strong> Todas as cobranças utilizam
                  payloads EMV simulados (<code className="font-mono">pixforge.simulated.non-bcb</code>)
                  sem integração com o Banco Central ou movimentação financeira real.
                </div>
              </div>

              <div className="divide-y divide-[#1E293B] rounded-lg border border-[#1E293B] bg-[#090D16]">
                {ENDPOINTS.map((ep) => (
                  <div key={`${ep.method}-${ep.path}`} className="p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-cyan-300">
                        {ep.method}
                      </span>
                      <code className="font-mono text-xs text-slate-100">{ep.path}</code>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-400">{ep.desc}</p>
                  </div>
                ))}
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
