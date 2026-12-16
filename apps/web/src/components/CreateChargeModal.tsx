"use client";

import type { CreateChargeInput } from "@pixforge/shared";
import { AnimatePresence, motion } from "framer-motion";
import { Dices, ShieldAlert, X } from "lucide-react";
import { useEffect, useState } from "react";
import { generateIdempotencyKey } from "@/lib/format";

interface CreateChargeModalProps {
  open: boolean;
  submitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onSubmit: (input: CreateChargeInput, idempotencyKey: string) => Promise<void>;
}

export function CreateChargeModal({
  open,
  submitting,
  errorMessage,
  onClose,
  onSubmit,
}: CreateChargeModalProps) {
  const [amountReais, setAmountReais] = useState("49.90");
  const [description, setDescription] = useState("Pedido Sandbox #1024");
  const [externalId, setExternalId] = useState("order_1024");
  const [expiresInSeconds, setExpiresInSeconds] = useState("1800");
  const [idempotencyKey, setIdempotencyKey] = useState(() => generateIdempotencyKey());
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLocalError(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    const normalized = amountReais.replace(",", ".").trim();
    const numericReais = Number(normalized);
    const amountCents = Math.round(numericReais * 100);
    const expires = Number(expiresInSeconds);

    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      setLocalError("Informe um valor positivo em reais (ex: 49.90).");
      return;
    }

    if (!Number.isInteger(expires) || expires < 60 || expires > 86400) {
      setLocalError("Expiração deve estar entre 60 e 86400 segundos.");
      return;
    }

    await onSubmit(
      {
        amountCents,
        description: description.trim() || undefined,
        externalId: externalId.trim() || undefined,
        expiresInSeconds: expires,
        metadata: { channel: "pixforge-workbench" },
      },
      idempotencyKey.trim()
    );
  };

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
          />

          {/* Modal Card */}
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-charge-title"
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="relative z-10 w-full max-w-md overflow-hidden rounded-xl border border-[#1E293B] bg-[#0B111E] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#1E293B] px-5 py-3.5">
              <div>
                <h3
                  id="create-charge-title"
                  className="text-sm font-semibold text-slate-100"
                >
                  Simular Cobrança Pix
                </h3>
                <p className="text-[11px] text-slate-400">
                  Dispara <span className="font-mono text-cyan-300">POST /v1/charges</span> + Outbox atômico
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                aria-label="Fechar modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4 p-5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Valor (R$)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={amountReais}
                    onChange={(e) => setAmountReais(e.target.value)}
                    placeholder="49.90"
                    className="w-full rounded-lg border border-[#1E293B] bg-[#090D16] px-3 py-2 font-mono text-sm text-slate-100 focus:border-cyan-500/60 focus:outline-none"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Expiração (seg)
                  </label>
                  <input
                    type="number"
                    min={60}
                    max={86400}
                    value={expiresInSeconds}
                    onChange={(e) => setExpiresInSeconds(e.target.value)}
                    className="w-full rounded-lg border border-[#1E293B] bg-[#090D16] px-3 py-2 font-mono text-sm text-slate-100 focus:border-cyan-500/60 focus:outline-none"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Descrição
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  maxLength={255}
                  placeholder="Assinatura mensal"
                  className="w-full rounded-lg border border-[#1E293B] bg-[#090D16] px-3 py-2 text-xs text-slate-100 focus:border-cyan-500/60 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  External ID <span className="text-slate-500">(opcional)</span>
                </label>
                <input
                  type="text"
                  value={externalId}
                  onChange={(e) => setExternalId(e.target.value)}
                  maxLength={255}
                  placeholder="order_1024"
                  className="w-full rounded-lg border border-[#1E293B] bg-[#090D16] px-3 py-2 font-mono text-xs text-slate-100 focus:border-cyan-500/60 focus:outline-none"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-medium text-slate-300">
                    Idempotency-Key
                  </label>
                  <button
                    type="button"
                    onClick={() => setIdempotencyKey(generateIdempotencyKey())}
                    className="inline-flex items-center gap-1 font-mono text-[10px] text-cyan-400 hover:text-cyan-300"
                  >
                    <Dices className="h-3 w-3" />
                    Gerar nova
                  </button>
                </div>
                <input
                  type="text"
                  value={idempotencyKey}
                  onChange={(e) => setIdempotencyKey(e.target.value)}
                  placeholder="idem_..."
                  className="w-full rounded-lg border border-[#1E293B] bg-[#090D16] px-3 py-2 font-mono text-xs text-cyan-200 focus:border-cyan-500/60 focus:outline-none"
                />
                <p className="mt-1 text-[10px] text-slate-500">
                  Reutilize a mesma chave com o mesmo payload para testar{" "}
                  <span className="font-mono text-slate-400">Idempotency-Replayed: true</span>.
                </p>
              </div>

              <div className="flex items-start gap-2 rounded-lg border border-cyan-500/20 bg-cyan-500/5 px-3 py-2 text-[11px] text-cyan-200/80">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
                <span>
                  Payload EMV marcado como <strong>pixforge.simulated.non-bcb</strong> — apenas para testes técnicos, sem valor financeiro real.
                </span>
              </div>

              {(localError || errorMessage) && (
                <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  {localError || errorMessage}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-[#1E293B] px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800/70"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-400 active:scale-[0.98] disabled:opacity-50"
                >
                  {submitting ? "Criando..." : "Criar Cobrança Pix"}
                </button>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
