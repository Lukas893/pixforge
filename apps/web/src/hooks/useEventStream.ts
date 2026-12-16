"use client";

import { realtimeEventSchema, type RealtimeEvent } from "@pixforge/shared";
import { useEffect, useRef, useState } from "react";
import { API_BASE_URL } from "@/lib/api";

export type SseConnectionState = "connected" | "reconnecting" | "offline";

const SSE_EVENT_NAMES = [
  "charge.created",
  "charge.paid",
  "charge.expired",
  "webhook.attempt",
  "webhook.delivered",
  "webhook.failed",
  "webhook.dead_letter",
] as const;

export interface UseEventStreamOptions {
  apiKey: string | null;
  enabled: boolean;
  onEvent: (event: RealtimeEvent) => void;
}

export function useEventStream({
  apiKey,
  enabled,
  onEvent,
}: UseEventStreamOptions): SseConnectionState {
  const [status, setStatus] = useState<SseConnectionState>(
    enabled ? "reconnecting" : "offline"
  );
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (!enabled || !apiKey) {
      setStatus("offline");
      return;
    }

    setStatus("reconnecting");
    const streamUrl = `${API_BASE_URL}/v1/events/stream?apiKey=${encodeURIComponent(apiKey)}`;
    const source = new EventSource(streamUrl);

    const handleConnected = () => {
      setStatus("connected");
    };

    const handleDomainEvent = (messageEvent: MessageEvent<string>) => {
      try {
        const parsed: unknown = JSON.parse(messageEvent.data);
        const validated = realtimeEventSchema.safeParse(parsed);
        if (validated.success) {
          onEventRef.current(validated.data);
        }
      } catch {
        // Ignore malformed frame
      }
    };

    source.onopen = () => {
      setStatus("connected");
    };

    source.onerror = () => {
      setStatus("reconnecting");
    };

    source.addEventListener("connected", handleConnected);
    for (const eventName of SSE_EVENT_NAMES) {
      source.addEventListener(eventName, handleDomainEvent as EventListener);
    }

    return () => {
      source.removeEventListener("connected", handleConnected);
      for (const eventName of SSE_EVENT_NAMES) {
        source.removeEventListener(eventName, handleDomainEvent as EventListener);
      }
      source.close();
    };
  }, [apiKey, enabled]);

  return status;
}
