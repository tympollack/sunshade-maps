/**
 * Formats a concise inline HUD health badge for failed map layers.
 */
export function formatLayerErrorBadge(httpStatus?: number | null): string {
  if (typeof httpStatus === "number" && Number.isInteger(httpStatus) && httpStatus >= 400) {
    return `${httpStatus} · Offline`;
  }
  return "Layer Error";
}

/**
 * Extracts an HTTP status code from a MapLibre/fetch error object or message when available.
 */
export function extractHttpStatus(error: unknown): number | null {
  if (typeof error === "object" && error !== null) {
    const rec = error as Record<string, unknown>;
    if (typeof rec.status === "number" && rec.status >= 400 && rec.status < 600) {
      return rec.status;
    }
    if (typeof rec.message === "string") {
      const match = /\b([45]\d{2})\b/.exec(rec.message);
      if (match) return Number(match[1]);
    }
  }
  if (typeof error === "string") {
    const match = /\b([45]\d{2})\b/.exec(error);
    if (match) return Number(match[1]);
  }
  return null;
}
