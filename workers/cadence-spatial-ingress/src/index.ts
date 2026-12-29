import { getResolution, isValidCell } from "h3-js";
import { consumeCadenceBatch } from "./consumer";
import {
  VALID_THEMATIC_TAGS,
  type CulturalThematicTag,
  type Env,
  type QueueBatch,
  type SanitizedCadenceTelemetry,
} from "./types";

const INGRESS_PATH = "/api/v1/cadence/telemetry";
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const ADMIN1_RE = /^[A-Z0-9-]{1,10}$/i;
const ISO3_RE = /^[A-Z]{3}$/i;
const MAX_VECTOR_DIM = 1536;
/** Strict finite component bound well inside pgvector float32 range (±3.4e38). */
export const MAX_VECTOR_COMPONENT_ABS = 1_000_000;
const TARGET_H3_RESOLUTION = 7;

export type SanitizeResult =
  | { ok: true; event: SanitizedCadenceTelemetry }
  | { ok: false; error: string };

/**
 * Constant-time string equality check using UTF-8 byte XOR accumulation.
 */
function timingSafeEqualString(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Anti-doxxing gate: allowlists strictly non-PII spatial telemetry fields and
 * explicitly drops any raw IP, GPS coordinate, email, or user account identifiers.
 */
export function sanitizeTelemetryPayload(raw: unknown, nowIso = new Date().toISOString()): SanitizeResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: "Payload must be a JSON object" };
  }

  const record = raw as Record<string, unknown>;

  if (typeof record.session_token_hash !== "string" || !SHA256_HEX_RE.test(record.session_token_hash)) {
    return { ok: false, error: "session_token_hash must be a 64-character hex SHA-256 hash" };
  }

  if (
    typeof record.h3_coarse_res7 !== "string" ||
    !isValidCell(record.h3_coarse_res7) ||
    getResolution(record.h3_coarse_res7) !== TARGET_H3_RESOLUTION
  ) {
    return { ok: false, error: "h3_coarse_res7 must be a valid resolution-7 H3 cell" };
  }

  if (!Array.isArray(record.attribute_affinity_vector) || record.attribute_affinity_vector.length === 0) {
    return { ok: false, error: "attribute_affinity_vector must be a non-empty numeric array" };
  }
  if (record.attribute_affinity_vector.length > MAX_VECTOR_DIM) {
    return { ok: false, error: `attribute_affinity_vector exceeds ${MAX_VECTOR_DIM} dimensions` };
  }

  const vector: number[] = [];
  for (const val of record.attribute_affinity_vector) {
    if (
      typeof val !== "number" ||
      !Number.isFinite(val) ||
      Math.abs(val) > MAX_VECTOR_COMPONENT_ABS
    ) {
      return {
        ok: false,
        error: `attribute_affinity_vector entries must be finite numbers within [-${MAX_VECTOR_COMPONENT_ABS}, ${MAX_VECTOR_COMPONENT_ABS}]`,
      };
    }
    vector.push(val);
  }

  if (typeof record.stance_w !== "number" || !Number.isFinite(record.stance_w) || record.stance_w < -2 || record.stance_w > 2) {
    return { ok: false, error: "stance_w must be a finite number in [-2, 2]" };
  }

  if (
    typeof record.conviction_z !== "number" ||
    !Number.isFinite(record.conviction_z) ||
    record.conviction_z < 0 ||
    record.conviction_z > 5
  ) {
    return { ok: false, error: "conviction_z must be a finite number in [0, 5]" };
  }

  const admin1Code =
    typeof record.admin1_code === "string" && ADMIN1_RE.test(record.admin1_code.trim())
      ? record.admin1_code.trim().toUpperCase()
      : "UNK";

  const countryIso =
    typeof record.country_iso === "string" && ISO3_RE.test(record.country_iso.trim())
      ? record.country_iso.trim().toUpperCase()
      : "USA";

  const primaryTag: CulturalThematicTag | null =
    typeof record.primary_thematic_tag === "string" &&
    VALID_THEMATIC_TAGS.has(record.primary_thematic_tag as CulturalThematicTag)
      ? (record.primary_thematic_tag as CulturalThematicTag)
      : null;

  // Explicitly construct allowlisted object; all unknown keys (ip, lat, lng, user_id, etc.) are dropped.
  return {
    ok: true,
    event: {
      session_token_hash: record.session_token_hash.toLowerCase(),
      h3_coarse_res7: record.h3_coarse_res7.toLowerCase(),
      attribute_affinity_vector: vector,
      stance_w: record.stance_w,
      conviction_z: record.conviction_z,
      admin1_code: admin1Code,
      country_iso: countryIso,
      primary_thematic_tag: primaryTag,
      received_at: nowIso,
    },
  };
}

/**
 * Strips identifying proxy/IP headers before constructing any downstream context.
 */
export function buildStrippedRequestMetadata(): Readonly<{ ipStripped: true }> {
  return { ipStripped: true };
}

export async function handleFetch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== INGRESS_PATH) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405, headers: { Allow: "POST" } });
  }

  // Fail-closed sender authentication so anonymous callers cannot forge radar aggregates.
  if (!env.CADENCE_INGRESS_SECRET) {
    return Response.json({ error: "Ingress authentication is not configured" }, { status: 503 });
  }

  const authHeader = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match || !timingSafeEqualString(match[1], env.CADENCE_INGRESS_SECRET)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const sanitized = sanitizeTelemetryPayload(body);
  if (!sanitized.ok) {
    return Response.json({ error: sanitized.error }, { status: 400 });
  }

  // Never log raw request headers, IP addresses, GPS coords, or session tokens.
  await env.CADENCE_SENTIMENT_QUEUE.send(sanitized.event);

  return Response.json(
    { status: "accepted", queue: "cadence-sentiment-queue" },
    { status: 202, headers: { "Cache-Control": "no-store" } },
  );
}

const worker = {
  fetch: handleFetch,
  async queue(batch: QueueBatch<SanitizedCadenceTelemetry>, env: Env): Promise<void> {
    await consumeCadenceBatch(batch, env);
  },
};

export default worker;
