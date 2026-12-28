import type {
  CulturalCellUpsertRow,
  CulturalThematicTag,
  Env,
  QueueBatch,
  SanitizedCadenceTelemetry,
} from "./types";

export const MAX_BATCH_SIZE = 500;
export const K_ANONYMITY_MIN = 10;
export const DP_UPPER_THRESHOLD = 50;
export const DP_EPSILON = 0.5;
export const TARGET_VECTOR_DIM = 1536;
const MAX_VECTOR_ABS = 1_000_000;

/** Bounded sensitivities for mean W in [-2, 2], mean Z_u in [0, 5], and pop variance in [0, 4]. */
const STANCE_W_RANGE = 4.0;
const CONVICTION_Z_RANGE = 5.0;
const VARIANCE_TAU_RANGE = 4.0;

/**
 * Samples Laplace(0, scale) noise using Web Crypto CSPRNG (inverse CDF).
 * Optional `uniformSource` allows deterministic verification in unit tests.
 */
export function sampleLaplaceNoise(
  scale: number,
  uniformSource: () => number = cryptoUniformOpen01,
): number {
  if (!Number.isFinite(scale) || scale <= 0) return 0;
  // Map uniform in (0, 1) to u in (-0.5, 0.5), clamped away from exact 0 / +-0.5 to avoid log(0).
  const raw = uniformSource();
  const clamped01 = Math.min(1 - 1e-12, Math.max(1e-12, raw));
  const u = clamped01 - 0.5;
  const sign = u < 0 ? -1 : 1;
  return -scale * sign * Math.log(1 - 2 * Math.abs(u));
}

function cryptoUniformOpen01(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return (buf[0] + 0.5) / 4294967296;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Formats a vector as pgvector literal padded/truncated to 1536 dimensions and clamped to float32-safe bounds. */
export function formatPgVector(values: readonly number[], dim = TARGET_VECTOR_DIM): string {
  const out = new Array<number>(dim).fill(0);
  const limit = Math.min(dim, values.length);
  for (let i = 0; i < limit; i += 1) {
    const v = values[i];
    out[i] = Number.isFinite(v) ? Number(clamp(v, -MAX_VECTOR_ABS, MAX_VECTOR_ABS).toFixed(6)) : 0;
  }
  return `[${out.join(",")}]`;
}

function pickDominantTag(tags: readonly (CulturalThematicTag | null)[]): CulturalThematicTag | null {
  const counts = new Map<CulturalThematicTag, number>();
  for (const tag of tags) {
    if (!tag) continue;
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  let best: CulturalThematicTag | null = null;
  let bestCount = 0;
  for (const [tag, count] of counts.entries()) {
    if (count > bestCount) {
      best = tag;
      bestCount = count;
    }
  }
  return best;
}

function averageVector(vectors: readonly (readonly number[])[]): number[] {
  const maxLen = Math.min(
    TARGET_VECTOR_DIM,
    vectors.reduce((acc, v) => Math.max(acc, v.length), 0),
  );
  const sums = new Array<number>(maxLen).fill(0);
  const counts = new Array<number>(maxLen).fill(0);
  for (const vec of vectors) {
    const limit = Math.min(maxLen, vec.length);
    for (let i = 0; i < limit; i += 1) {
      const val = vec[i];
      if (Number.isFinite(val)) {
        sums[i] += clamp(val, -MAX_VECTOR_ABS, MAX_VECTOR_ABS);
        counts[i] += 1;
      }
    }
  }
  return sums.map((s, i) => (counts[i] > 0 ? s / counts[i] : 0));
}

function populationVariance(values: readonly number[], mean: number): number {
  if (values.length === 0) return 0;
  let sumSq = 0;
  for (const v of values) {
    const d = v - mean;
    sumSq += d * d;
  }
  return sumSq / values.length;
}

function parseTimestampMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export interface AggregateOptions {
  epsilon?: number;
  nowIso?: string;
  uniformSource?: () => number;
}

/**
 * Aggregates sanitized telemetry events by `h3_coarse_res7`:
 *  - Deduplicates repeated `session_token_hash` entries keeping the newest `received_at`
 *  - Withholds cells where `N < 10` completely (zero emission)
 *  - For sparse cohorts `10 <= N < 50`, injects calibrated Laplace DP noise splitting the
 *    total cell budget `ε = 0.5` equally across `(W, Z_u, τ)` via sequential composition,
 *    then clamps outputs to valid domain bounds (post-processing preserves ε-DP).
 */
export function aggregateWithDifferentialPrivacy(
  events: readonly SanitizedCadenceTelemetry[],
  options: AggregateOptions = {},
): CulturalCellUpsertRow[] {
  const epsilon = options.epsilon ?? DP_EPSILON;
  const nowIso = options.nowIso ?? new Date().toISOString();
  const uniformSource = options.uniformSource;

  const grouped = new Map<string, Map<string, SanitizedCadenceTelemetry>>();
  for (const event of events.slice(0, MAX_BATCH_SIZE)) {
    let cellBucket = grouped.get(event.h3_coarse_res7);
    if (!cellBucket) {
      cellBucket = new Map<string, SanitizedCadenceTelemetry>();
      grouped.set(event.h3_coarse_res7, cellBucket);
    }
    const existing = cellBucket.get(event.session_token_hash);
    if (!existing || parseTimestampMs(event.received_at) >= parseTimestampMs(existing.received_at)) {
      cellBucket.set(event.session_token_hash, event);
    }
  }

  const rows: CulturalCellUpsertRow[] = [];

  for (const [h3Index, sessionMap] of grouped.entries()) {
    const items = [...sessionMap.values()];
    const n = items.length;

    // Strict K-anonymity suppression gate: withhold N < 10 completely.
    if (n < K_ANONYMITY_MIN) {
      continue;
    }

    const wValues = items.map((e) => clamp(e.stance_w, -2, 2));
    const zValues = items.map((e) => clamp(e.conviction_z, 0, 5));
    let meanW = wValues.reduce((sum, v) => sum + v, 0) / n;
    let meanZ = zValues.reduce((sum, v) => sum + v, 0) / n;
    let varianceTau = populationVariance(wValues, meanW);

    // Calibrated Laplace DP noise across all 3 published statistics for sparse cells (10 <= N < 50).
    if (n < DP_UPPER_THRESHOLD) {
      const perMetricEpsilon = epsilon / 3;
      const scaleW = STANCE_W_RANGE / (n * perMetricEpsilon);
      const scaleZ = CONVICTION_Z_RANGE / (n * perMetricEpsilon);
      const scaleTau = VARIANCE_TAU_RANGE / (n * perMetricEpsilon);
      meanW = clamp(meanW + sampleLaplaceNoise(scaleW, uniformSource), -2, 2);
      meanZ = clamp(meanZ + sampleLaplaceNoise(scaleZ, uniformSource), 0, 5);
      varianceTau = clamp(varianceTau + sampleLaplaceNoise(scaleTau, uniformSource), 0, VARIANCE_TAU_RANGE);
    }

    const centroid = averageVector(items.map((e) => e.attribute_affinity_vector));
    const first = items[0];

    rows.push({
      h3_index_res7: h3Index,
      admin1_code: first.admin1_code,
      country_iso: first.country_iso,
      sample_density: n,
      weighted_favorability_w: Number(meanW.toFixed(6)),
      relative_conviction_z: Number(meanZ.toFixed(6)),
      variance_tau: Number(varianceTau.toFixed(6)),
      attribute_vector: formatPgVector(centroid),
      primary_thematic_tag: pickDominantTag(items.map((e) => e.primary_thematic_tag)),
      updated_at: nowIso,
    });
  }

  return rows;
}

export async function upsertCulturalCells(
  rows: readonly CulturalCellUpsertRow[],
  env: Pick<Env, "SUPABASE_URL" | "SUPABASE_SERVICE_ROLE_KEY">,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  if (rows.length === 0) return { ok: true, count: 0 };

  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return { ok: false, error: "Supabase credentials are not configured" };
  }

  const endpoint = `${env.SUPABASE_URL.replace(/\/$/, "")}/rest/v1/cultural_sentiment_cells?on_conflict=h3_index_res7`;
  const res = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept-Profile": "valerie",
      "Content-Profile": "valerie",
      Prefer: "resolution=merge-duplicates,return=minimal",
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    },
    body: JSON.stringify(rows),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    return { ok: false, error: `Supabase upsert failed (${res.status}): ${detail.slice(0, 200)}` };
  }

  return { ok: true, count: rows.length };
}

export async function consumeCadenceBatch(
  batch: QueueBatch<SanitizedCadenceTelemetry>,
  env: Pick<Env, "SUPABASE_URL" | "SUPABASE_SERVICE_ROLE_KEY">,
  fetchImpl: typeof fetch = fetch,
  options: AggregateOptions = {},
): Promise<{ upserted: number; withheld: boolean }> {
  const events = batch.messages.map((m) => m.body);
  const rows = aggregateWithDifferentialPrivacy(events, options);

  if (rows.length === 0) {
    for (const msg of batch.messages) msg.ack();
    return { upserted: 0, withheld: true };
  }

  const result = await upsertCulturalCells(rows, env, fetchImpl);
  if (!result.ok) {
    console.error("[cadence-spatial-ingress] batch upsert failed:", result.error);
    for (const msg of batch.messages) msg.retry();
    return { upserted: 0, withheld: false };
  }

  for (const msg of batch.messages) msg.ack();
  return { upserted: result.count, withheld: false };
}
