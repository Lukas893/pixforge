"use client";

import type { ChargeResponse, ChargeStatus } from "@pixforge/shared";
import { AnimatePresence, motion } from "framer-motion";
import { Plus, QrCode, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { formatBrlFromCents, formatClockTime, shortId } from "@/lib/format";

const STATUS_BADGE_STYLES: Record<ChargeStatus, string> = {
  PAID: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  PENDING: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  EXPIRED: "border-slate-600/40 bg-slate-800/80 text-slate-400",
  FAILED: "border-red-500/30 bg-red-500/10 text-red-300",
};

const FILTER_OPTIONS: Array<"ALL" | ChargeStatus> = [
  "ALL",
  "PENDING",
  "PAID",
  "EXPIRED",
];

interface ChargesSidebarProps {
  charges: ChargeResponse[];
  selectedChargeId: string | null;
  onSelectCharge: (chargeId: string) => void;
  onOpenCreateModal: () => void;
}

export function ChargesSidebar({
  charges,
  selectedChargeId,
  onSelectCharge,
  onOpenCreateModal,
}: ChargesSidebarProps) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | ChargeStatus>("ALL");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return charges.filter((charge) => {
      if (statusFilter !== "ALL" && charge.status !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        charge.id.toLowerCase().includes(q) ||
        (charge.description ?? "").toLowerCase().includes(q) ||
        (charge.externalId ?? "").toLowerCase().includes(q) ||
        formatBrlFromCents(charge.amountCents).toLowerCase().includes(q)
      );
    });
  }, [charges, search, statusFilter]);

  return (
    <aside className="flex flex-col rounded-xl border border-[#1E293B] bg-[#0F172A]/60 lg:h-[calc(100vh-7.5rem)]">
      {/* Header */}
      <div className="border-b border-[#1E293B] p-3.5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <QrCode className="h-4 w-4 shrink-0 text-cyan-400" />
            <h2 className="truncate text-xs font-semibold uppercase tracking-wider text-slate-300">
              Pix Charges
            </h2>
            <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-400">
              {charges.length}
            </span>
          </div>

          <button
            type="button"
            onClick={onOpenCreateModal}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-cyan-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-400 active:scale-[0.97]"
          >
            <Plus className="h-3.5 w-3.5 shrink-0 stroke-[2.5]" />
            <span>Simular Pix</span>
          </button>
        </div>

        {/* Search input */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar ID, descrição, valor..."
            className="w-full rounded-lg border border-[#1E293B] bg-[#090D16] py-1.5 pl-8 pr-3 text-xs text-slate-200 placeholder:text-slate-500 focus:border-cyan-500/60 focus:outline-none"
          />
        </div>

        {/* Quick status filters */}
        <div className="mt-2.5 flex items-center gap-1">
          {FILTER_OPTIONS.map((opt) => {
            const active = statusFilter === opt;
            return (
              <button
                key={opt}
                type="button"
                onClick={() => setStatusFilter(opt)}
                className={`rounded-md px-2 py-1 font-mono text-[10px] font-medium transition-colors ${
                  active
                    ? "bg-slate-800 text-cyan-300"
                    : "text-slate-500 hover:bg-slate-800/50 hover:text-slate-300"
                }`}
              >
                {opt}
              </button>
            );
          })}
        </div>
      </div>

      {/* Animated list */}
      <div className="flex-1 overflow-y-auto p-2.5">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[#1E293B] px-4 py-10 text-center">
            <p className="text-xs font-medium text-slate-400">
              Nenhuma cobrança encontrada
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              Clique em &ldquo;+ Simular Pix&rdquo; para criar uma cobrança sandbox.
            </p>
          </div>
        ) : (
          <div className="space-y-1.5">
            <AnimatePresence initial={false}>
              {filtered.map((charge) => {
                const isSelected = charge.id === selectedChargeId;
                return (
                  <motion.button
                    key={charge.id}
                    type="button"
                    layout
                    initial={{ opacity: 0, scale: 0.97, y: -6 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.97 }}
                    transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                    onClick={() => onSelectCharge(charge.id)}
                    className={`group w-full rounded-lg border p-3 text-left transition-colors ${
                      isSelected
                        ? "border-cyan-500/50 bg-[#0B111E] shadow-[inset_0_0_0_1px_rgba(6,182,212,0.15)]"
                        : "border-[#1E293B]/80 bg-[#0B111E]/50 hover:border-slate-700 hover:bg-[#0B111E]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-mono text-sm font-semibold tabular-nums text-slate-100">
                        {formatBrlFromCents(charge.amountCents)}
                      </span>
                      <span
                        className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wide ${STATUS_BADGE_STYLES[charge.status]}`}
                      >
                        {charge.status}
                      </span>
                    </div>

                    <p className="mt-1 truncate text-xs text-slate-300">
                      {charge.description || "Cobrança Pix Simulada"}
                    </p>

                    <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-slate-500">
                      <span>chg_{shortId(charge.id)}</span>
                      <span className="tabular-nums">
                        {formatClockTime(charge.createdAt)}
                      </span>
                    </div>
                  </motion.button>
                );
              })}
            </AnimatePresence>
          </div>
        )}
      </div>
    </aside>
  );
}
