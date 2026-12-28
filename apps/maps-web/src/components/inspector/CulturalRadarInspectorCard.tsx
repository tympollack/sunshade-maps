"use client";

import { useState } from "react";
import { ProximityDivergenceGauge } from "@/components/inspector/ProximityDivergenceGauge";
import {
  THEMATIC_DIAGNOSTICS,
  formatThematicTag,
  type CulturalSentimentCell,
} from "@/lib/valerie/culturalRadar";

export interface CulturalRadarInspectorCardProps {
  cell: CulturalSentimentCell;
  /** Optional callback triggered after a successful surge dispatch. */
  onSurgeTriggered?: (result: { id: string; h3_index_res7: string; status: string }) => void;
}

type SurgeState =
  | { status: "idle" }
  | { status: "submitting" }
  | { status: "success"; triggerId: string }
  | { status: "error"; message: string };

function TelemetryBar({ label, value }: { label: string; value: number }) {
  const clamped = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
  return (
    <div>
      <div className="flex justify-between text-[10px] text-ink-muted">
        <span>{label}</span>
        <span className="tabular-nums text-ink">{clamped.toFixed(0)}%</span>
      </div>
      <div className="mt-0.5 h-1.5 w-full bg-[#13204A]">
        <div
          aria-hidden
          className="h-full bg-[#00E5FF]"
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  );
}

/**
 * Early-warning Cultural Radar diagnostic card rendered inside the Map Inspector Drawer.
 * Tech-Blueprint palette: Navy surface #0B132B, Cornflower border #4A90E2, Cyan accent #00E5FF.
 */
export function CulturalRadarInspectorCard({
  cell,
  onSurgeTriggered,
}: CulturalRadarInspectorCardProps) {
  const [surge, setSurge] = useState<SurgeState>({ status: "idle" });
  const [showTooltip, setShowTooltip] = useState(false);

  const diagnostic = cell.primary_thematic_tag ? THEMATIC_DIAGNOSTICS[cell.primary_thematic_tag] : null;
  const pillLabel = formatThematicTag(cell.primary_thematic_tag);

  const handleTriggerSurge = async () => {
    setSurge({ status: "submitting" });
    try {
      const res = await fetch("/api/v1/valerie/surge/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ h3_index_res7: cell.h3_index_res7 }),
      });

      const body = (await res.json().catch(() => null)) as {
        id?: string;
        h3_index_res7?: string;
        status?: string;
        error?: string;
      } | null;

      if (!res.ok) {
        setSurge({
          status: "error",
          message: body?.error ?? `Request failed (HTTP ${res.status})`,
        });
        return;
      }

      const id = body?.id ?? "queued";
      setSurge({ status: "success", triggerId: id });
      if (body?.id && body?.h3_index_res7 && body?.status) {
        onSurgeTriggered?.({
          id: body.id,
          h3_index_res7: body.h3_index_res7,
          status: body.status,
        });
      }
    } catch (error) {
      setSurge({
        status: "error",
        message: error instanceof Error ? error.message : "Network error",
      });
    }
  };

  return (
    <section
      aria-label="Cultural Radar Diagnostics"
      data-testid="cultural-radar-inspector-card"
      className="space-y-2.5 border border-[#4A90E2] bg-[#0B132B] p-3 font-mono text-xs text-ink"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[10px] uppercase tracking-[0.18em] text-[#00E5FF]">
            Cultural Radar · Early Warning
          </div>
          <div className="mt-0.5 tabular-nums text-[11px] text-ink-muted">
            {cell.h3_index_res7} · N = {cell.sample_density}
          </div>
        </div>
        <div className="relative">
          <button
            type="button"
            aria-label="Why pop culture is an early-warning indicator"
            aria-expanded={showTooltip}
            onClick={() => setShowTooltip((prev) => !prev)}
            onMouseEnter={() => setShowTooltip(true)}
            onMouseLeave={() => setShowTooltip(false)}
            className="border border-[#4A90E2] px-1.5 py-0.5 text-[10px] text-[#00E5FF] hover:bg-[#13204A]"
          >
            ?
          </button>
          {showTooltip && (
            <div
              role="tooltip"
              className="absolute right-0 top-6 z-20 w-56 border border-[#4A90E2] bg-[#070D1F] p-2 text-[10px] leading-relaxed text-ink"
            >
              Changes in the pacing, tone, and themes people consume often shift before formal
              surveys or physical infrastructure failures show stress. Tracking aggregate patterns
              (never individuals) helps communities spot burnout and distrust early.
            </div>
          )}
        </div>
      </div>

      {/* Diagnostic Category Pill */}
      <div>
        <span
          data-testid="cultural-diagnostic-pill"
          className="inline-block border border-[#4A90E2] bg-[#13204A] px-2 py-1 text-[10px] uppercase tracking-wider text-[#00E5FF]"
        >
          {pillLabel}
        </span>
        {diagnostic && (
          <p className="mt-1.5 text-[10px] leading-relaxed text-ink-muted">
            {diagnostic.summary}
          </p>
        )}
      </div>

      {/* Attribute Telemetry Bars */}
      <div className="space-y-2 border-t border-[#4A90E2]/40 pt-2">
        <div className="text-[10px] uppercase tracking-[0.16em] text-[#00E5FF]">
          Media Attribute Signals
        </div>
        <TelemetryBar label="Pacing Velocity" value={cell.pacing_velocity} />
        <TelemetryBar label="Desensitization Index" value={cell.desensitization_index} />
        <TelemetryBar label="Isolation Score" value={cell.isolation_score} />
      </div>

      {/* Conviction & Epistemic Confidence Metrics */}
      <dl className="grid grid-cols-2 gap-2 border-t border-[#4A90E2]/40 pt-2">
        <div className="border border-[#4A90E2]/40 bg-[#070D1F] px-2 py-1.5">
          <dt className="text-[10px] text-ink-muted">Relative Conviction (Z_u)</dt>
          <dd className="mt-0.5 text-sm tabular-nums text-[#00E5FF]">
            {cell.relative_conviction_z.toFixed(2)}σ
          </dd>
        </div>
        <div className="border border-[#4A90E2]/40 bg-[#070D1F] px-2 py-1.5">
          <dt className="text-[10px] text-ink-muted">Epistemic Confidence</dt>
          <dd className="mt-0.5 text-sm tabular-nums text-ink">
            {cell.epistemic_confidence_pct.toFixed(0)}%
          </dd>
        </div>
      </dl>

      {/* Proximity Divergence Gauge */}
      {cell.parent_avg_w !== null ? (
        <ProximityDivergenceGauge
          localW={cell.weighted_favorability_w}
          externalW={cell.parent_avg_w}
        />
      ) : (
        <div className="border border-[#4A90E2]/40 px-2.5 py-1.5 text-[10px] text-ink-muted">
          Regional baseline (W_external) unavailable for proximity comparison.
        </div>
      )}

      {/* Action Trigger for Active Anomaly Divergence */}
      {cell.anomaly_divergence_flag && (
        <div className="space-y-1.5 border-t border-[#4A90E2]/40 pt-2">
          <button
            type="button"
            data-testid="trigger-civic-surge-button"
            disabled={surge.status === "submitting" || surge.status === "success"}
            onClick={() => void handleTriggerSurge()}
            className="w-full border border-[#00E5FF] bg-[#00E5FF]/15 px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-[#00E5FF] transition-colors hover:bg-[#00E5FF]/25 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {surge.status === "submitting"
              ? "Dispatching Surge…"
              : surge.status === "success"
                ? "Civic Surge Queued"
                : "Trigger Votary Civic Surge"}
          </button>

          {surge.status === "success" && (
            <p role="status" className="text-[10px] text-[#00E5FF]">
              Surge logged ({surge.triggerId.slice(0, 8)}).
            </p>
          )}
          {surge.status === "error" && (
            <p role="alert" className="text-[10px] text-[#E63946]">
              {surge.message}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
