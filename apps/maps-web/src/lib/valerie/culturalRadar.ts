import { getResolution, isValidCell } from "h3-js";
import { K_MIN_RESPONDENTS, VALERIE_H3_RESOLUTION } from "@/lib/valerie/sentiment";

export const CULTURAL_THEMATIC_TAGS = [
  "DOPAMINE_BURNOUT",
  "CLOUT_NIHILISM",
  "CYBER_DECAY",
  "GRIEF_TECH",
  "BALANCED_STABILITY",
] as const;

export type CulturalThematicTag = (typeof CULTURAL_THEMATIC_TAGS)[number];

/** Exact task-specified ramp: Crimson (-2.0) → Amber (0.0) → Emerald (+2.0). */
export const CULTURAL_SENTIMENT_RAMP = [
  { score: -2.0, color: "#E63946" },
  { score: 0.0, color: "#FFB703" },
  { score: 2.0, color: "#2A9D8F" },
] as const;

export const CULTURAL_ANOMALY_CYAN = "#00E5FF";
export const CULTURAL_ANOMALY_PERIOD_SECONDS = 2.4;
export const MAX_CONVICTION_SIGMA = 3.0;
export const MAX_EXTRUSION_METERS = 1200;
export const PROXIMITY_GAP_ALERT_THRESHOLD = 1.2;

export interface CulturalSentimentCell {
  id: string;
  h3_index_res7: string;
  admin1_code: string;
  country_iso: string;
  sample_density: number;
  weighted_favorability_w: number;
  relative_conviction_z: number;
  variance_tau: number;
  pacing_velocity: number;
  desensitization_index: number;
  isolation_score: number;
  epistemic_confidence_pct: number;
  primary_thematic_tag: CulturalThematicTag | null;
  anomaly_divergence_flag: boolean;
  updated_at: string;
  /** Regional parent (admin1/country) average weighted favorability for Proximity Gap calculation. */
  parent_avg_w: number | null;
  /** Optional cosine distance between media attribute vector and civic theta centroid. */
  cosine_distance?: number | null;
}

export interface CulturalRadarResponse {
  cells: CulturalSentimentCell[];
  parent_avg_w: number | null;
}

export interface ThematicDiagnosticInfo {
  pill: string;
  summary: string;
}

export const THEMATIC_DIAGNOSTICS: Readonly<Record<CulturalThematicTag, ThematicDiagnosticInfo>> = {
  DOPAMINE_BURNOUT: {
    pill: "Mrs. Bowles Syndrome: Dopamine Burnout",
    summary: "Rapid-cut media saturation coincides with declining civic patience and emotional fatigue.",
  },
  CLOUT_NIHILISM: {
    pill: "Status Fatigue: Clout Nihilism",
    summary: "Performative outrage signals outpace grounded neighborhood trust and institutional participation.",
  },
  CYBER_DECAY: {
    pill: "Signal Erosion: Cyber Decay",
    summary: "Elevated exposure to degraded or synthetic media correlates with local skepticism.",
  },
  GRIEF_TECH: {
    pill: "Loss Compression: Grief Tech",
    summary: "High concentration of parasocial or memorial media themes alongside elevated civic stress.",
  },
  BALANCED_STABILITY: {
    pill: "Baseline Signal: Balanced Stability",
    summary: "Observed media attributes track closely with steady local civic sentiment.",
  },
};

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Maps `weighted_favorability_w` (-2.0 .. +2.0) to an RGBA tuple along
 * Crimson (#E63946) -> Amber (#FFB703) -> Emerald (#2A9D8F).
 */
export function culturalFillColorRgba(
  weightedFavorabilityW: number,
  alpha = 205,
): [number, number, number, number] {
  const s = Number.isFinite(weightedFavorabilityW)
    ? Math.min(2.0, Math.max(-2.0, weightedFavorabilityW))
    : 0.0;
  const [a, b] =
    s <= 0
      ? [CULTURAL_SENTIMENT_RAMP[0], CULTURAL_SENTIMENT_RAMP[1]]
      : [CULTURAL_SENTIMENT_RAMP[1], CULTURAL_SENTIMENT_RAMP[2]];
  const t = (s - a.score) / (b.score - a.score);
  const ca = hexToRgb(a.color);
  const cb = hexToRgb(b.color);
  return [
    Math.round(ca[0] + (cb[0] - ca[0]) * t),
    Math.round(ca[1] + (cb[1] - ca[1]) * t),
    Math.round(ca[2] + (cb[2] - ca[2]) * t),
    alpha,
  ];
}

export function culturalFillColorHex(weightedFavorabilityW: number): string {
  const [r, g, b] = culturalFillColorRgba(weightedFavorabilityW, 255);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

/**
 * Maps `relative_conviction_z` (0..3.0 sigma) to 3D extrusion height (0m..1200m).
 */
export function culturalElevationMeters(relativeConvictionZ: number): number {
  if (!Number.isFinite(relativeConvictionZ) || relativeConvictionZ <= 0) return 0;
  const clamped = Math.min(MAX_CONVICTION_SIGMA, relativeConvictionZ);
  return (clamped / MAX_CONVICTION_SIGMA) * MAX_EXTRUSION_METERS;
}

export interface ProximityGapResult {
  delta: number;
  isAstroturfAlert: boolean;
}

/**
 * Computes Δ = |W_local - W_external| and flags synthetic astroturf discrepancies when Δ > 1.2.
 */
export function computeProximityGap(localW: number, externalW: number): ProximityGapResult {
  const delta = Math.abs(localW - externalW);
  return {
    delta: Number.isFinite(delta) ? delta : 0,
    isAstroturfAlert: Number.isFinite(delta) && delta > PROXIMITY_GAP_ALERT_THRESHOLD,
  };
}

export function isCulturalThematicTag(value: unknown): value is CulturalThematicTag {
  return typeof value === "string" && (CULTURAL_THEMATIC_TAGS as readonly string[]).includes(value);
}

export function isValidCulturalRow(row: unknown): row is CulturalSentimentCell {
  if (typeof row !== "object" || row === null) return false;
  const r = row as Record<string, unknown>;
  if (typeof r.h3_index_res7 !== "string") return false;
  if (!isValidCell(r.h3_index_res7) || getResolution(r.h3_index_res7) !== VALERIE_H3_RESOLUTION) return false;
  if (typeof r.sample_density !== "number" || !Number.isFinite(r.sample_density)) return false;
  if (r.sample_density < K_MIN_RESPONDENTS) return false;
  if (typeof r.weighted_favorability_w !== "number" || !Number.isFinite(r.weighted_favorability_w)) return false;
  if (typeof r.relative_conviction_z !== "number" || !Number.isFinite(r.relative_conviction_z)) return false;
  if (typeof r.variance_tau !== "number" || !Number.isFinite(r.variance_tau)) return false;
  if (r.primary_thematic_tag !== null && r.primary_thematic_tag !== undefined && !isCulturalThematicTag(r.primary_thematic_tag)) {
    return false;
  }
  return true;
}

/** Defense-in-depth client/server K-anonymity gate (N >= 10) for cultural sentiment cells. */
export function filterKAnonymousCulturalRows(
  rows: readonly unknown[],
  fallbackParentAvgW: number | null = null,
): CulturalSentimentCell[] {
  const out: CulturalSentimentCell[] = [];
  for (const raw of rows) {
    if (!isValidCulturalRow(raw)) continue;
    const r = raw as unknown as Record<string, unknown>;
    const h3 = r.h3_index_res7 as string;
    const sampleDensity = r.sample_density as number;
    const weightedW = r.weighted_favorability_w as number;
    const convictionZ = r.relative_conviction_z as number;
    const varianceTau = r.variance_tau as number;
    const parentAvg =
      typeof r.parent_avg_w === "number" && Number.isFinite(r.parent_avg_w)
        ? r.parent_avg_w
        : fallbackParentAvgW;
    out.push({
      id: typeof r.id === "string" ? r.id : h3,
      h3_index_res7: h3,
      admin1_code: typeof r.admin1_code === "string" ? r.admin1_code : "",
      country_iso: typeof r.country_iso === "string" ? r.country_iso : "USA",
      sample_density: sampleDensity,
      weighted_favorability_w: weightedW,
      relative_conviction_z: convictionZ,
      variance_tau: varianceTau,
      pacing_velocity: typeof r.pacing_velocity === "number" && Number.isFinite(r.pacing_velocity) ? r.pacing_velocity : 0,
      desensitization_index:
        typeof r.desensitization_index === "number" && Number.isFinite(r.desensitization_index)
          ? r.desensitization_index
          : 0,
      isolation_score: typeof r.isolation_score === "number" && Number.isFinite(r.isolation_score) ? r.isolation_score : 0,
      epistemic_confidence_pct:
        typeof r.epistemic_confidence_pct === "number" && Number.isFinite(r.epistemic_confidence_pct)
          ? r.epistemic_confidence_pct
          : 0,
      primary_thematic_tag: isCulturalThematicTag(r.primary_thematic_tag) ? r.primary_thematic_tag : null,
      anomaly_divergence_flag: Boolean(r.anomaly_divergence_flag),
      updated_at: typeof r.updated_at === "string" ? r.updated_at : new Date().toISOString(),
      parent_avg_w: parentAvg,
      cosine_distance:
        typeof r.cosine_distance === "number" && Number.isFinite(r.cosine_distance) ? r.cosine_distance : null,
    });
  }
  return out;
}

export function formatThematicTag(tag: CulturalThematicTag | null): string {
  if (!tag) return "Unclassified";
  return THEMATIC_DIAGNOSTICS[tag].pill;
}
