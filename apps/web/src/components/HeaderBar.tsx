"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  BookOpen,
  Check,
  Copy,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  Zap,
} from "lucide-react";
import { useState } from "react";
import type { SseConnectionState } from "@/hooks/useEventStream";
import type { RateLimitSnapshot } from "@/lib/api";
import { maskSecret } from "@/lib/format";

interface HeaderBarProps {
  apiKey: string | null;
  rateLimit: RateLimitSnapshot;
  sseStatus: SseConnectionState;
  offlineMode: boolean;
  resettingSession: boolean;
  onResetSession: () => void;
  onOpenDocs: () => void;
}

export function HeaderBar({
  apiKey,
  rateLimit,
  sseStatus,
  offlineMode,
  resettingSession,
  onResetSession,
  onOpenDocs,
}: HeaderBarProps) {
  const [copiedKey, setCopiedKey] = useState(false);

  const ratio =
    rateLimit.limit > 0
      ? Math.max(0, Math.min(1, rateLimit.remaining / rateLimit.limit))
      : 1;

  const rateColor =
    ratio > 0.5
      ? "bg-emerald-400"
      : ratio > 0.2
        ? "bg-amber-400"
        : "bg-red-400";

  const handleCopyKey = async () => {
    if (!apiKey) return;
    try {
      await navigator.clipboard.writeText(apiKey);
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-[#1E293B] bg-[#090D16]/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 lg:px-6">
        {/* Brand + Sandbox non-BCB disclosure */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-400">
              <Zap className="h-4 w-4 fill-cyan-400/20" />
            </div>
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold tracking-tight text-slate-100">
                  PixForge
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider text-cyan-300">
                  <ShieldAlert className="h-3 w-3" />
                  SANDBOX · Não-BCB
                </span>
              </div>
              <span className="text-[11px] text-slate-500">
                Simulated Pix &amp; Webhook Workbench
              </span>
            </div>
          </div>
        </div>

        {/* Operational Widgets */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Rate Limit Status */}
          <div
            className="flex items-center gap-2.5 rounded-lg border border-[#1E293B] bg-[#0F172A]/70 px-3 py-1.5"
            title="Atualizado pelos headers X-RateLimit-Limit e X-RateLimit-Remaining"
          >
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-3 text-[10px] uppercase tracking-wider text-slate-400">
                <span>Rate Limit</span>
                <span className="font-mono font-medium tabular-nums text-slate-200">
                  {rateLimit.remaining}/{rateLimit.limit}
                </span>
              </div>
              <div className="h-1.5 w-24 overflow-hidden rounded-full bg-slate-800">
                <motion.div
                  className={`h-full origin-left rounded-full ${rateColor}`}
                  initial={false}
                  animate={{ scaleX: ratio }}
                  transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1] }}
                />
              </div>
            </div>
          </div>

          {/* API Key Widget */}
          <div className="flex items-center gap-1.5 rounded-lg border border-[#1E293B] bg-[#0F172A]/70 px-2.5 py-1.5">
            <KeyRound className="h-3.5 w-3.5 text-cyan-400" />
            <span className="font-mono text-xs text-slate-300">
              {apiKey ? maskSecret(apiKey, 10, 4) : "Provisioning..."}
            </span>
            <button
              type="button"
              onClick={handleCopyKey}
              disabled={!apiKey}
              className="ml-1 inline-flex h-6 w-6 items-center justify-center rounded border border-transparent text-slate-400 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-slate-100 active:scale-95 disabled:opacity-40"
              aria-label="Copiar API Key"
              title="Copiar API Key"
            >
              <AnimatePresence mode="wait" initial={false}>
                {copiedKey ? (
                  <motion.span
                    key="copied"
                    initial={{ opacity: 0, scale: 0.8 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.8 }}
                    transition={{ duration: 0.14 }}
                  >
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  </motion.span>
                ) : (
                  <motion.span
                    key="copy"
                    initial={{ opacity: 0, scale: 0.8 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.8 }}
                    transition={{ duration: 0.14 }}
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </motion.span>
                )}
              </AnimatePresence>
            </button>
          </div>

          {/* Reset Demo Session */}
          <button
            type="button"
            onClick={onResetSession}
            disabled={resettingSession}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E293B] bg-[#0F172A]/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-800/80 hover:text-slate-100 active:scale-[0.98] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 text-slate-400 ${resettingSession ? "animate-spin" : ""}`}
            />
            <span className="hidden sm:inline">Nova Sessão Demo</span>
          </button>

          {/* SSE Status Indicator */}
          <div className="flex items-center gap-2 rounded-lg border border-[#1E293B] bg-[#0F172A]/70 px-2.5 py-1.5 text-xs">
            <span className="relative flex h-2 w-2">
              {sseStatus === "connected" && !offlineMode && (
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              )}
              <span
                className={`relative inline-flex h-2 w-2 rounded-full ${
                  offlineMode
                    ? "bg-amber-400"
                    : sseStatus === "connected"
                      ? "bg-emerald-400"
                      : "bg-amber-400"
                }`}
              />
            </span>
            <span className="font-mono text-[11px] text-slate-300">
              {offlineMode
                ? "SSE Preview"
                : sseStatus === "connected"
                  ? "SSE Connected"
                  : "Reconnecting"}
            </span>
          </div>

          {/* Docs / OpenAPI Button */}
          <button
            type="button"
            onClick={onOpenDocs}
            className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-300 transition-colors hover:bg-cyan-500/20 active:scale-[0.98]"
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>Docs / API</span>
          </button>
        </div>
      </div>
    </header>
  );
}
