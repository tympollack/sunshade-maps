"use client";

import { useEffect, useState } from "react";
import type { PickingInfo } from "@deck.gl/core";
import { H3HexagonLayer } from "@deck.gl/geo-layers";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { LayerPanel } from "@/components/hud/LayerPanel";
import { useInspector } from "@/components/map/InspectorContext";
import {
  CulturalAnomalyPulseExtension,
  createAnomalyPulseLoop,
} from "@/components/map/shaders/culturalAnomalyShader";
import { bboxContains, isAbortError, normalizeViewport, padBBox, type BBox } from "@/lib/gis/cagis";
import { useMapInspectorStore } from "@/lib/inspector/culturalStore";
import {
  CULTURAL_ANOMALY_CYAN,
  CULTURAL_ANOMALY_PERIOD_SECONDS,
  CULTURAL_SENTIMENT_RAMP,
  culturalElevationMeters,
  culturalFillColorRgba,
  filterKAnonymousCulturalRows,
  formatThematicTag,
  type CulturalRadarResponse,
  type CulturalSentimentCell,
} from "@/lib/valerie/culturalRadar";
import { K_MIN_RESPONDENTS } from "@/lib/valerie/sentiment";

const LAYER_ID = "cultural-sentiment-h3";
/** Matches ValerieSentimentLayer so padded res-7 viewports stay under MAX_CELLS_PER_REQUEST (5000). */
const MIN_ZOOM = 10;
const FETCH_DEBOUNCE_MS = 400;
const PREFETCH_PAD_RATIO = 0.15;
const MAX_DATA_AGE_MS = 120_000;

type Status =
  | { state: "hidden" }
  | { state: "below-min-zoom" }
  | { state: "loading" }
  | { state: "loaded"; cells: number; anomalies: number }
  | { state: "error"; message: string };

function isCulturalRadarResponse(body: unknown): body is CulturalRadarResponse {
  return (
    typeof body === "object" &&
    body !== null &&
    Array.isArray((body as { cells?: unknown }).cells)
  );
}

/**
 * Interleaved Deck.gl H3HexagonLayer projecting cultural sentiment vectors across
 * H3 resolution-7 cells under MapLibre label layers (`beforeId: 'watername_ocean'`).
 *
 * - Hue: `weighted_favorability_w` (-2.0..+2.0) -> Crimson (#E63946) -> Amber (#FFB703) -> Emerald (#2A9D8F)
 * - Height: `relative_conviction_z` (0..3.0 sigma) -> 0m..1200m
 * - Pulse Shader: `anomaly_divergence_flag === true` -> 2.4s cyan (#00E5FF) GPU pulse
 */
export function CulturalH3DeckLayer() {
  const { map } = useInspector();
  const {
    culturalLayerVisible,
    setCulturalLayerVisible,
    selectedCulturalCell,
    setSelectedCulturalCell,
    hoverCulturalCell,
    setHoverCulturalCell,
  } = useMapInspectorStore();
  const [status, setStatus] = useState<Status>({ state: "loading" });

  useEffect(() => {
    if (!map || !culturalLayerVisible) {
      return;
    }

    const activeMap = map;
    const beforeId = activeMap.getLayer("watername_ocean") ? "watername_ocean" : undefined;
    const pulseExtension = new CulturalAnomalyPulseExtension();
    let currentCells: CulturalSentimentCell[] = [];
    let currentTimeSeconds = 0;
    let disposed = false;

    const buildLayer = (cells: CulturalSentimentCell[], timeSeconds: number) =>
      new H3HexagonLayer<CulturalSentimentCell>({
        id: LAYER_ID,
        data: cells,
        pickable: true,
        extruded: true,
        filled: true,
        wireframe: false,
        coverage: 0.92,
        beforeId,
        getHexagon: (d) => d.h3_index_res7,
        getFillColor: (d) => culturalFillColorRgba(d.weighted_favorability_w),
        getElevation: (d) => culturalElevationMeters(d.relative_conviction_z),
        getAnomalyFlag: (d: unknown) => Boolean((d as CulturalSentimentCell).anomaly_divergence_flag),
        anomalyPeriodSeconds: CULTURAL_ANOMALY_PERIOD_SECONDS,
        anomalyIntensity: 0.9,
        anomalyTimeSeconds: timeSeconds,
        extensions: [pulseExtension],
        updateTriggers: {
          getFillColor: cells.length,
          getElevation: cells.length,
        },
        onHover: (info: PickingInfo<CulturalSentimentCell>) => {
          if (disposed) return;
          if (info.object) {
            setHoverCulturalCell({ cell: info.object, x: info.x, y: info.y });
          } else {
            setHoverCulturalCell(null);
          }
        },
        onClick: (info: PickingInfo<CulturalSentimentCell>) => {
          if (disposed || !info.object) return;
          setSelectedCulturalCell(info.object);
        },
      } as ConstructorParameters<typeof H3HexagonLayer<CulturalSentimentCell>>[0]);

    const overlay = new MapboxOverlay({
      interleaved: true,
      layers: [buildLayer(currentCells, currentTimeSeconds)],
    });

    activeMap.addControl(overlay as unknown as Parameters<typeof activeMap.addControl>[0]);

    const pulseLoop = createAnomalyPulseLoop((elapsedSeconds) => {
      if (disposed) return;
      currentTimeSeconds = elapsedSeconds;
      overlay.setProps({ layers: [buildLayer(currentCells, currentTimeSeconds)] });
    });

    const syncPulseLoop = () => {
      const hasAnomaly = currentCells.some((c) => c.anomaly_divergence_flag);
      if (hasAnomaly && !disposed) {
        pulseLoop.start();
      } else {
        pulseLoop.stop();
      }
    };

    let loaded: { bbox: BBox; at: number } | null = null;
    let controller: AbortController | undefined;
    let debounce: ReturnType<typeof setTimeout> | undefined;

    const update = (next: Status) => {
      if (!disposed) setStatus(next);
    };

    const load = async () => {
      const zoom = activeMap.getZoom();
      if (zoom < MIN_ZOOM) {
        controller?.abort();
        if (currentCells.length > 0 || loaded) {
          loaded = null;
          currentCells = [];
          overlay.setProps({ layers: [buildLayer([], 0)] });
          syncPulseLoop();
        }
        update({ state: "below-min-zoom" });
        return;
      }

      const b = activeMap.getBounds();
      const viewport = normalizeViewport(b.getWest(), b.getSouth(), b.getEast(), b.getNorth());
      if (loaded && bboxContains(loaded.bbox, viewport) && Date.now() - loaded.at < MAX_DATA_AGE_MS) {
        return;
      }

      controller?.abort();
      const current = new AbortController();
      controller = current;
      update({ state: "loading" });

      const padded = padBBox(viewport, PREFETCH_PAD_RATIO);
      const bbox: BBox = [
        Math.max(-180, padded[0]),
        Math.max(-90, padded[1]),
        Math.min(180, padded[2]),
        Math.min(90, padded[3]),
      ];

      try {
        const res = await fetch(
          `/api/v1/valerie/cultural-radar?bbox=${bbox.map((n) => n.toFixed(6)).join(",")}`,
          { signal: current.signal, credentials: "same-origin" },
        );
        if (!res.ok) {
          const detail = (await res.json().catch(() => null)) as { error?: string } | null;
          if (res.status === 400 && detail?.error?.includes("max 5000")) {
            update({ state: "below-min-zoom" });
            return;
          }
          throw new Error(detail?.error ?? `Cultural Radar API responded with HTTP ${res.status}`);
        }
        const body: unknown = await res.json();
        if (!isCulturalRadarResponse(body)) {
          throw new Error("Cultural Radar API returned an unexpected payload");
        }
        if (current.signal.aborted || disposed) return;

        const filtered = filterKAnonymousCulturalRows(body.cells, body.parent_avg_w);
        loaded = { bbox, at: Date.now() };
        currentCells = filtered;
        overlay.setProps({ layers: [buildLayer(currentCells, currentTimeSeconds)] });
        syncPulseLoop();

        update({
          state: "loaded",
          cells: filtered.length,
          anomalies: filtered.filter((c) => c.anomaly_divergence_flag).length,
        });
      } catch (error) {
        if (isAbortError(error) || current.signal.aborted) return;
        console.error("[maps-web] Cultural radar query failed:", error);
        update({
          state: "error",
          message: error instanceof Error ? error.message : "Query failed",
        });
      }
    };

    const scheduleLoad = () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => void load(), FETCH_DEBOUNCE_MS);
    };

    activeMap.on("moveend", scheduleLoad);
    void load();

    return () => {
      disposed = true;
      clearTimeout(debounce);
      controller?.abort();
      pulseLoop.stop();
      setHoverCulturalCell(null);
      activeMap.off("moveend", scheduleLoad);
      if (activeMap.getStyle()) {
        activeMap.removeControl(overlay as unknown as Parameters<typeof activeMap.removeControl>[0]);
      }
      overlay.finalize();
    };
  }, [map, culturalLayerVisible, setHoverCulturalCell, setSelectedCulturalCell]);

  if (!map) return null;

  const effectiveStatus: Status = culturalLayerVisible ? status : { state: "hidden" };
  const gradient = `linear-gradient(to right, ${CULTURAL_SENTIMENT_RAMP.map((s) => s.color).join(", ")})`;

  return (
    <>
      <LayerPanel interactive>
        <div className="flex items-center justify-between gap-3">
          <div className="hud-label">Cultural Radar · H3</div>
          <label className="flex cursor-pointer items-center gap-1.5 text-ink-muted">
            <input
              type="checkbox"
              checked={culturalLayerVisible}
              onChange={(e) => {
                setCulturalLayerVisible(e.target.checked);
                if (!e.target.checked && selectedCulturalCell) {
                  setHoverCulturalCell(null);
                }
              }}
              className="accent-cyan"
            />
            Show
          </label>
        </div>

        <div className="mt-1.5 h-2 w-full" style={{ background: gradient }} aria-hidden />
        <div className="mt-0.5 flex justify-between text-[10px] text-ink-muted">
          <span>-2.0</span>
          <span>W Favorability</span>
          <span>+2.0</span>
        </div>
        <div className="mt-0.5 flex items-center justify-between text-[10px] text-ink-muted">
          <span>Height = Z_u (0-3σ)</span>
          <span className="inline-flex items-center gap-1" style={{ color: CULTURAL_ANOMALY_CYAN }}>
            <span
              aria-hidden
              className="inline-block h-1.5 w-1.5"
              style={{ backgroundColor: CULTURAL_ANOMALY_CYAN }}
            />
            Pulse
          </span>
        </div>

        <div className="mt-1.5 text-ink" aria-live="polite">
          {describeStatus(effectiveStatus)}
        </div>
      </LayerPanel>

      {hoverCulturalCell && culturalLayerVisible && (
        <div
          role="tooltip"
          className="hud-panel pointer-events-none fixed z-50 px-2.5 py-1.5 font-mono text-[11px] text-ink"
          style={{
            left: Math.min(hoverCulturalCell.x + 14, typeof window !== "undefined" ? window.innerWidth - 260 : hoverCulturalCell.x + 14),
            top: Math.max(8, hoverCulturalCell.y + 14),
          }}
        >
          <div className="hud-label">{hoverCulturalCell.cell.h3_index_res7}</div>
          <div className="mt-0.5">Sample density: N = {hoverCulturalCell.cell.sample_density}</div>
          <div className="text-ink-muted">
            {formatThematicTag(hoverCulturalCell.cell.primary_thematic_tag)}
          </div>
          {hoverCulturalCell.cell.anomaly_divergence_flag && (
            <div className="mt-0.5" style={{ color: CULTURAL_ANOMALY_CYAN }}>
              Divergence anomaly active
            </div>
          )}
        </div>
      )}
    </>
  );
}

function describeStatus(s: Status): string {
  switch (s.state) {
    case "hidden":
      return "Layer hidden";
    case "below-min-zoom":
      return `Zoom in to zoom ≥ ${MIN_ZOOM}`;
    case "loading":
      return "Loading…";
    case "loaded":
      if (s.cells === 0) {
        return `No cells meet N ≥ ${K_MIN_RESPONDENTS}`;
      }
      return s.anomalies > 0
        ? `${s.cells} cell${s.cells === 1 ? "" : "s"} · ${s.anomalies} anomaly`
        : `${s.cells} cell${s.cells === 1 ? "" : "s"} · N ≥ ${K_MIN_RESPONDENTS}`;
    case "error":
      return `Unavailable (${s.message})`;
  }
}
