export function formatBrlFromCents(amountCents: number): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(amountCents / 100);
}

export function formatClockTime(iso: string): string {
  try {
    const date = new Date(iso);
    return date.toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return iso;
  }
}

export function formatDateTimeShort(iso: string): string {
  try {
    const date = new Date(iso);
    return date.toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return iso;
  }
}

export function maskSecret(value: string, prefixLen = 12, suffixLen = 4): string {
  if (value.length <= prefixLen + suffixLen) {
    return value;
  }
  return `${value.slice(0, prefixLen)}••••${value.slice(-suffixLen)}`;
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function generateIdempotencyKey(): string {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `idem_${random}`;
}
