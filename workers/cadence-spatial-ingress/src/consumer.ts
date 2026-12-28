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

/** Bounded sensitivities for mean W in [-2, 2] (range 4) and mean Z_u in [0, 5] (range 5). */
const STANCE_W_RANGE = 4.0;
const CONVICTION_Z_RANGE = 5.0;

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

/** Formats a vector as pgvector literal padded/truncated to 1536 dimensions. */
export function formatPgVector(values: readonly number[], dim = TARGET_VECTOR_DIM): string {
  const out = new Array<number>(dim).fill(0);
  const limit = Math.min(dim, values.length);
  for (let i = 0; i < limit; i += 1) {
    const v = values[i];
    out[i] = Number.isFinite(v) ? Number(v.toFixed(6)) : 0;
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
        sums[i] += val;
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

export interface AggregateOptions {
  epsilon?: number;
  nowIso?: string;
  uniformSource?: () => number;
}

/**
 * Aggregates sanitized telemetry events by `h3_coarse_res7`:
 *  - Deduplicates repeated `session_token_hash` entries per cell within the batch
 *  - Withholds cells where `N < 10` completely (zero emission)
 *  - Injects calibrated Laplace noise (`ε = 0.5`) into aggregate W and Z_u when `10 <= N < 50`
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
    // Keep latest event per hashed session token within this batch to resist vote inflation.
    cellBucket.set(event.session_token_hash, event);
  }

  const rows: CulturalCellUpsertRow[] = [];

  for (const [h3Index, sessionMap] of grouped.entries()) {
    const items = [...sessionMap.values()];
    const n = items.length;

    // Strict K-anonymity suppression gate: withhold N < 10 completely.
    if (n < K_ANONYMITY_MIN) {
      continue;
    }

    const wValues = items.map((e) => e.stance_w);
    const zValues = items.map((e) => e.conviction_z);
    let meanW = wValues.reduce((sum, v) => sum + v, 0) / n;
    let meanZ = zValues.reduce((sum, v) => sum + v, 0) / n;
    const varianceTau = populationVariance(wValues, meanW);

    // Calibrated Laplace DP noise for sparse cells (10 <= N < 50).
    if (n < DP_UPPER_THRESHOLD) {
      const scaleW = STANCE_W_RANGE / (n * epsilon);
      const scaleZ = CONVICTION_Z_RANGE / (n * epsilon);
      meanW += sampleLaplaceNoise(scaleW, uniformSource);
      meanZ = Math.max(0, meanZ + sampleLaplaceNoise(scaleZ, uniformSource));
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
