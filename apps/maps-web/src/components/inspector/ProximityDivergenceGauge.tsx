"use client";

import {
  PROXIMITY_GAP_ALERT_THRESHOLD,
  computeProximityGap,
  culturalFillColorHex,
} from "@/lib/valerie/culturalRadar";

export interface ProximityDivergenceGaugeProps {
  /** Local H3 cell average sentiment (W_local, -2.0 .. +2.0). */
  localW: number;
  /** Parent state/regional average sentiment (W_external, -2.0 .. +2.0). */
  externalW: number;
  /** Optional plain-language label for the external comparison cohort. */
  externalLabel?: string;
}

function sentimentBarPercent(w: number): number {
  if (!Number.isFinite(w)) return 50;
  const clamped = Math.min(2.0, Math.max(-2.0, w));
  return ((clamped + 2.0) / 4.0) * 100;
}

function formatW(w: number): string {
  if (!Number.isFinite(w)) return "—";
  return `${w >= 0 ? "+" : ""}${w.toFixed(2)}`;
}

/**
 * Compares inside-cell resident sentiment (W_local) against the broader regional
 * baseline (W_external) to surface synthetic astroturf discrepancies when Δ > 1.2.
 */
export function ProximityDivergenceGauge({
  localW,
  externalW,
  externalLabel = "Outside regional observers",
}: ProximityDivergenceGaugeProps) {
  const { delta, isAstroturfAlert } = computeProximityGap(localW, externalW);
  const localPct = sentimentBarPercent(localW);
  const externalPct = sentimentBarPercent(externalW);
  const spanLeft = Math.min(localPct, externalPct);
  const spanWidth = Math.abs(localPct - externalPct);

  return (
    <div
      data-testid="proximity-divergence-gauge"
      className="border border-[#4A90E2]/60 bg-[#0B132B] p-2.5 font-mono text-[11px] text-ink"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] uppercase tracking-[0.16em] text-[#00E5FF]">
          Proximity Divergence
        </span>
        <span
          data-testid="proximity-gap-delta"
          className="tabular-nums text-ink"
          aria-label={`Proximity gap delta ${delta.toFixed(2)}`}
        >
          Δ = {delta.toFixed(2)}
        </span>
      </div>

      <div className="mt-2 space-y-2">
        <div>
          <div className="flex justify-between text-[10px] text-ink-muted">
            <span>Impacted local cohort (W_local)</span>
            <span className="tabular-nums text-ink">{formatW(localW)}</span>
          </div>
          <div className="relative mt-0.5 h-2 w-full bg-[#13204A]">
            <div
              aria-hidden
              className="absolute inset-y-0 left-1/2 w-px bg-[#4A90E2]/50"
            />
            <div
              aria-hidden
              className="absolute inset-y-0 w-2 -translate-x-1/2"
              style={{
                left: `${localPct}%`,
                backgroundColor: culturalFillColorHex(localW),
              }}
            />
          </div>
        </div>

        <div>
          <div className="flex justify-between text-[10px] text-ink-muted">
            <span>{externalLabel} (W_external)</span>
            <span className="tabular-nums text-ink">{formatW(externalW)}</span>
          </div>
          <div className="relative mt-0.5 h-2 w-full bg-[#13204A]">
            <div
              aria-hidden
              className="absolute inset-y-0 left-1/2 w-px bg-[#4A90E2]/50"
            />
            <div
              aria-hidden
              className="absolute inset-y-0 w-2 -translate-x-1/2"
              style={{
                left: `${externalPct}%`,
                backgroundColor: culturalFillColorHex(externalW),
              }}
            />
          </div>
        </div>

        <div>
          <div className="flex justify-between text-[10px] text-ink-muted">
            <span>Gap span (alert threshold &gt; {PROXIMITY_GAP_ALERT_THRESHOLD.toFixed(1)})</span>
            <span className="tabular-nums">{delta.toFixed(2)} / 4.00</span>
          </div>
          <div className="relative mt-0.5 h-1.5 w-full bg-[#13204A]">
            <div
              aria-hidden
              className="h-full"
              style={{
                marginLeft: `${spanLeft}%`,
                width: `${Math.max(spanWidth, 1)}%`,
                backgroundColor: isAstroturfAlert ? "#00E5FF" : "#4A90E2",
              }}
            />
          </div>
        </div>
      </div>

      {isAstroturfAlert && (
        <div
          role="alert"
          data-testid="astroturf-discrepancy-badge"
          className="mt-2.5 border border-[#00E5FF] bg-[#00E5FF]/10 px-2 py-1.5 text-[10px] leading-snug text-[#00E5FF]"
        >
          Synthetic Astroturf Discrepancy: External sentiment does not match corridor ground truth
        </div>
      )}
    </div>
  );
}
