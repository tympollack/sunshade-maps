"use client";

import { useEffect, useRef, useState } from "react";
import type { ExpressionSpecification, GeoJSONSource, MapMouseEvent } from "maplibre-gl";
import { BLUEPRINT } from "@/lib/theme";
import { bboxContains, isAbortError, normalizeViewport, padBBox, queryParcelAtPoint, type BBox } from "@/lib/gis/cagis";
import { RetryBackoff } from "@/lib/map/backoff";
import { claimMapClick } from "@/lib/map/clickGuard";
import { extractHttpStatus, formatLayerErrorBadge } from "@/lib/map/layerHealth";
import {
  DECAY_COLORS,
  resolveClickedNodeSelection,
  type PatchworkNodeCollection,
  type PatchworkNodeFeature,
} from "@/lib/patchwork/nodes";
import { LayerPanel } from "@/components/hud/LayerPanel";
import { useInspector } from "./InspectorContext";

const SOURCE = "patchwork-nodes";
const PARCEL_SOURCE = "patchwork-node-parcel";

const CLUSTERS = "pw-clusters";
const CLUSTER_COUNT = "pw-cluster-count";
const PULSE = "pw-pulse";
const NODES = "pw-nodes";
const SELECTED = "pw-node-selected";
const PARCEL_FILL = "pw-node-parcel-fill";
const PARCEL_LINE = "pw-node-parcel-line";
const ALL_LAYERS = [PARCEL_LINE, PARCEL_FILL, SELECTED, NODES, PULSE, CLUSTER_COUNT, CLUSTERS];

const MIN_ZOOM = 9;
const FETCH_DEBOUNCE_MS = 300;
const PREFETCH_PAD_RATIO = 0.25;
/** Decay colours are NOW()-relative, so reuse of already-loaded data expires. */
const MAX_DATA_AGE_MS = 60_000;
const PULSE_PERIOD_MS = 1600;
const PULSE_FRAME_MS = 33;
const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

const NODE_COLOR: ExpressionSpecification = [
  "match",
  ["get", "severity"],
  3,
  DECAY_COLORS.red,
  2,
  DECAY_COLORS.yellow,
  1,
  DECAY_COLORS.green,
  DECAY_COLORS.unknown,
];
const CLUSTER_COLOR: ExpressionSpecification = [
  "match",
  ["get", "maxSeverity"],
  3,
  DECAY_COLORS.red,
  2,
  DECAY_COLORS.yellow,
  1,
  DECAY_COLORS.green,
  DECAY_COLORS.unknown,
];

type Status =
  | { state: "hidden" }
  | { state: "below-min-zoom" }
  | { state: "loading" }
  | { state: "loaded"; count: number; truncated: boolean }
  | { state: "error"; httpStatus: number | null };

function isNodeCollection(body: unknown): body is PatchworkNodeCollection {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { type?: unknown }).type === "FeatureCollection" &&
    Array.isArray((body as { features?: unknown }).features)
  );
}

/**
 * PatchWork verified-infrastructure overlay. Nodes stream per viewport from
 * `/api/v1/spatial/nodes`, cluster with MapLibre's built-in supercluster, and render as
 * WebGL circles coloured by decay state (decaying nodes pulse). Clicking a node publishes
 * it to the Inspector HUD and highlights the CAGIS parcel it sits on.
 */
export function PatchworkNodeLayer() {
  const { map, selectedNode, setSelectedNode } = useInspector();
  const [status, setStatus] = useState<Status>({ state: "below-min-zoom" });
  const [visible, setVisible] = useState(true);
  const retryRef = useRef<(() => void) | null>(null);

  // The Inspector drawer can clear the selection from outside this component; drop the node
  // highlight and the parcel outline too.
  useEffect(() => {
    if (!map || selectedNode || !map.getStyle()) return;
    if (map.getLayer(SELECTED)) map.setFilter(SELECTED, ["==", ["get", "node_id"], ""]);
    (map.getSource(PARCEL_SOURCE) as GeoJSONSource | undefined)?.setData(EMPTY);
  }, [map, selectedNode]);

  useEffect(() => {
    if (!map || !visible) return;
    const activeMap = map;

    activeMap.addSource(SOURCE, {
      type: "geojson",
      data: EMPTY,
      cluster: true,
      clusterRadius: 48,
      clusterMaxZoom: 14,
      clusterProperties: { maxSeverity: ["max", ["get", "severity"]] },
    });
    activeMap.addSource(PARCEL_SOURCE, { type: "geojson", data: EMPTY });

    activeMap.addLayer({
      id: PARCEL_FILL,
      type: "fill",
      source: PARCEL_SOURCE,
      paint: { "fill-color": BLUEPRINT.cyan, "fill-opacity": 0.12 },
    });
    activeMap.addLayer({
      id: PARCEL_LINE,
      type: "line",
      source: PARCEL_SOURCE,
      paint: { "line-color": BLUEPRINT.cyan, "line-width": 2.5 },
    });
    activeMap.addLayer({
      id: CLUSTERS,
      type: "circle",
      source: SOURCE,
      filter: ["has", "point_count"],
      paint: {
        "circle-color": CLUSTER_COLOR,
        "circle-opacity": 0.85,
        "circle-radius": ["step", ["get", "point_count"], 14, 10, 18, 50, 24, 200, 30],
        "circle-stroke-color": BLUEPRINT.navy,
        "circle-stroke-width": 2,
      },
    });
    activeMap.addLayer({
      id: CLUSTER_COUNT,
      type: "symbol",
      source: SOURCE,
      filter: ["has", "point_count"],
      layout: {
        "text-field": ["get", "point_count_abbreviated"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 12,
        "text-allow-overlap": true,
      },
      paint: { "text-color": BLUEPRINT.navy },
    });
    // Pulse ring: only decaying (yellow/red) unclustered nodes; animated below.
    activeMap.addLayer({
      id: PULSE,
      type: "circle",
      source: SOURCE,
      filter: ["all", ["!", ["has", "point_count"]], [">=", ["get", "severity"], 2]],
      paint: {
        "circle-color": NODE_COLOR,
        "circle-opacity": 0.35,
        "circle-radius": 12,
        "circle-pitch-alignment": "map",
      },
    });
    activeMap.addLayer({
      id: NODES,
      type: "circle",
      source: SOURCE,
      filter: ["!", ["has", "point_count"]],
      paint: {
        "circle-color": NODE_COLOR,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 4, 16, 8],
        "circle-stroke-color": BLUEPRINT.navy,
        "circle-stroke-width": 1.5,
      },
    });
    activeMap.addLayer({
      id: SELECTED,
      type: "circle",
      source: SOURCE,
      filter: ["==", ["get", "node_id"], ""],
      paint: {
        "circle-color": "rgba(0,0,0,0)",
        "circle-radius": 13,
        "circle-stroke-color": BLUEPRINT.cyan,
        "circle-stroke-width": 2,
      },
    });

    // ─── Viewport loading ────────────────────────────────────────────────
    const backoff = new RetryBackoff({ baseDelayMs: 2_000, maxDelayMs: 16_000, maxFailures: 3 });
    let loaded: { bbox: BBox; at: number } | null = null;
    let lastError: { httpStatus: number | null } | null = null;
    let controller: AbortController | undefined;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    let hasDecaying = false;
    const nodesById = new Map<string, PatchworkNodeFeature>();

    const source = () => activeMap.getSource(SOURCE) as GeoJSONSource | undefined;

    const clearLoadedData = () => {
      loaded = null;
      hasDecaying = false;
      nodesById.clear();
      source()?.setData(EMPTY);
    };

    const enforceMinZoom = (): boolean => {
      if (activeMap.getZoom() >= MIN_ZOOM) return false;
      controller?.abort();
      if (loaded) clearLoadedData();
      if (!disposed) setStatus({ state: "below-min-zoom" });
      return true;
    };

    const load = async (force = false) => {
      if (enforceMinZoom()) return;

      if (!force && !backoff.canAttempt()) {
        if (lastError && !disposed) {
          setStatus({ state: "error", httpStatus: lastError.httpStatus });
        }
        return;
      }

      const b = activeMap.getBounds();
      const viewport = normalizeViewport(b.getWest(), b.getSouth(), b.getEast(), b.getNorth());
      if (!force && loaded && bboxContains(loaded.bbox, viewport) && Date.now() - loaded.at < MAX_DATA_AGE_MS) return;

      controller?.abort();
      const current = new AbortController();
      controller = current;
      if (!disposed) setStatus({ state: "loading" });

      const padded = padBBox(viewport, PREFETCH_PAD_RATIO);
      const bbox: BBox = [Math.max(-180, padded[0]), padded[1], Math.min(180, padded[2]), padded[3]];
      try {
        const res = await fetch(`/api/v1/spatial/nodes?bbox=${bbox.map((n) => n.toFixed(6)).join(",")}`, {
          signal: current.signal,
        });
        if (!res.ok) throw new Error(`Node API responded with HTTP ${res.status}`);
        const body: unknown = await res.json();
        if (!isNodeCollection(body)) throw new Error("Node API returned an unexpected payload");
        if (current.signal.aborted || disposed) return;

        backoff.reset();
        lastError = null;
        loaded = { bbox, at: Date.now() };
        hasDecaying = body.features.some((f) => f.properties.severity >= 2);
        nodesById.clear();
        for (const feature of body.features) {
          nodesById.set(feature.properties.node_id, feature);
        }
        source()?.setData(body);
        setStatus({ state: "loaded", count: body.features.length, truncated: body.truncated });
      } catch (error) {
        if (isAbortError(error) || current.signal.aborted) return;
        const delay = backoff.recordFailure();
        const httpStatus = extractHttpStatus(error);
        lastError = { httpStatus };
        if (backoff.failureCount === 1 || delay === null) {
          console.warn(
            delay === null
              ? "[maps-web] PatchWork node query failed (max retries reached; pausing):"
              : "[maps-web] PatchWork node query failed (retrying with backoff):",
            error,
          );
        }
        if (!disposed) setStatus({ state: "error", httpStatus });
      }
    };

    retryRef.current = () => {
      backoff.reset();
      lastError = null;
      void load(true);
    };

    const scheduleLoad = () => {
      controller?.abort();
      clearTimeout(debounce);
      // Always enforce the minimum-zoom clearing rule even when network retries are paused.
      if (enforceMinZoom()) return;
      if (backoff.exhausted) {
        if (lastError && !disposed) {
          setStatus({ state: "error", httpStatus: lastError.httpStatus });
        }
        return;
      }
      const wait = Math.max(FETCH_DEBOUNCE_MS, backoff.remainingMs());
      debounce = setTimeout(() => void load(), wait);
    };
    activeMap.on("moveend", scheduleLoad);
    void load();

    // A stationary map must still pick up nodes that cross their yellow/red expiry, so re-check
    // at half the data-age window (load() is a no-op while cached or in error backoff).
    const refreshTimer = setInterval(() => {
      if (!document.hidden && !backoff.exhausted) void load();
    }, MAX_DATA_AGE_MS / 2);

    // ─── Pulse animation (decaying nodes only; honours reduced motion) ───
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let lastFrame = 0;
    const animate = (now: number) => {
      raf = requestAnimationFrame(animate);
      if (!hasDecaying || now - lastFrame < PULSE_FRAME_MS) return;
      lastFrame = now;
      const phase = (now % PULSE_PERIOD_MS) / PULSE_PERIOD_MS;
      activeMap.setPaintProperty(PULSE, "circle-radius", 8 + phase * 16);
      activeMap.setPaintProperty(PULSE, "circle-opacity", 0.45 * (1 - phase));
    };
    if (reducedMotion) {
      activeMap.setPaintProperty(PULSE, "circle-radius", 12);
    } else {
      raf = requestAnimationFrame(animate);
    }

    // ─── Interaction ─────────────────────────────────────────────────────
    let parcelController: AbortController | undefined;

    const clearSelection = () => {
      parcelController?.abort();
      activeMap.setFilter(SELECTED, ["==", ["get", "node_id"], ""]);
      (activeMap.getSource(PARCEL_SOURCE) as GeoJSONSource | undefined)?.setData(EMPTY);
      setSelectedNode(null);
    };

    const onClick = (e: MapMouseEvent) => {
      const hits = activeMap.queryRenderedFeatures(e.point, { layers: [CLUSTERS, NODES] });
      const hit = hits[0];
      if (!hit) {
        clearSelection();
        return;
      }

      if (hit.layer.id === CLUSTERS) {
        const clusterId = hit.properties?.cluster_id;
        if (typeof clusterId !== "number" || hit.geometry.type !== "Point") return;
        // Claim the click synchronously so MapCanvas's delayed pan-to-click glide never cuts short the zoom.
        claimMapClick(e.originalEvent);
        const center = hit.geometry.coordinates as [number, number];
        source()
          ?.getClusterExpansionZoom(clusterId)
          .then((z) => activeMap.easeTo({ center, zoom: z + 0.5, duration: 400 }))
          .catch((error: unknown) => console.error("[maps-web] cluster expansion failed:", error));
        return;
      }

      if (hit.geometry.type !== "Point") return;
      const selection = resolveClickedNodeSelection(
        hit.properties ?? {},
        hit.geometry.coordinates as [number, number],
        nodesById,
      );
      if (!selection) return;

      setSelectedNode(selection);
      activeMap.setFilter(SELECTED, ["==", ["get", "node_id"], selection.node_id]);

      // Highlight the county parcel this node intersects using its recorded coordinates.
      parcelController?.abort();
      const pc = new AbortController();
      parcelController = pc;
      queryParcelAtPoint({ lng: selection.lng, lat: selection.lat }, { signal: pc.signal })
        .then((parcel) => {
          if (pc.signal.aborted) return;
          const target = activeMap.getSource(PARCEL_SOURCE) as GeoJSONSource | undefined;
          target?.setData(parcel ? { type: "FeatureCollection", features: [parcel] } : EMPTY);
        })
        .catch((error: unknown) => {
          if (isAbortError(error) || pc.signal.aborted) return;
          console.error("[maps-web] parcel highlight lookup failed:", error);
        });
    };

    const onEnter = () => {
      activeMap.getCanvas().style.cursor = "pointer";
    };
    const onLeave = () => {
      activeMap.getCanvas().style.cursor = "";
    };

    activeMap.on("click", onClick);
    activeMap.on("mouseenter", CLUSTERS, onEnter);
    activeMap.on("mouseleave", CLUSTERS, onLeave);
    activeMap.on("mouseenter", NODES, onEnter);
    activeMap.on("mouseleave", NODES, onLeave);

    return () => {
      disposed = true;
      retryRef.current = null;
      clearTimeout(debounce);
      clearInterval(refreshTimer);
      cancelAnimationFrame(raf);
      controller?.abort();
      parcelController?.abort();
      activeMap.off("moveend", scheduleLoad);
      activeMap.off("click", onClick);
      activeMap.off("mouseenter", CLUSTERS, onEnter);
      activeMap.off("mouseleave", CLUSTERS, onLeave);
      activeMap.off("mouseenter", NODES, onEnter);
      activeMap.off("mouseleave", NODES, onLeave);
      setSelectedNode(null);
      // The map may already be torn down (MapCanvas removes it on unmount).
      if (!activeMap.getStyle()) return;
      ALL_LAYERS.forEach((id) => {
        if (activeMap.getLayer(id)) activeMap.removeLayer(id);
      });
      [SOURCE, PARCEL_SOURCE].forEach((id) => {
        if (activeMap.getSource(id)) activeMap.removeSource(id);
      });
    };
  }, [map, setSelectedNode, visible]);

  if (!map) return null;

  return (
    <LayerPanel interactive>
      <div className="flex items-center justify-between gap-3">
        <div className="hud-label">PatchWork · Verified Nodes</div>
        <label className="flex cursor-pointer items-center gap-1.5 text-ink-muted">
          <input
            type="checkbox"
            checked={visible}
            onChange={(e) => {
              setVisible(e.target.checked);
              if (!e.target.checked) setStatus({ state: "hidden" });
            }}
            className="accent-cyan"
          />
          Show
        </label>
      </div>
      {visible && (
        <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-ink-muted" aria-label="Decay legend">
          {(["green", "yellow", "red", "unknown"] as const).map((d) => (
            <li key={d} className="flex items-center gap-1">
              <span aria-hidden className="inline-block h-2 w-2" style={{ backgroundColor: DECAY_COLORS[d] }} />
              {d === "unknown" ? "no expiry" : d}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1 flex items-center justify-between gap-2 text-ink-muted" aria-live="polite">
        <span>In view</span>
        {status.state === "error" ? (
          <span className="flex items-center gap-1.5 text-[10px]">
            <span className="border border-amber-400/50 bg-amber-950/50 px-1.5 py-0.5 text-amber-300">
              {formatLayerErrorBadge(status.httpStatus)}
            </span>
            <button
              type="button"
              onClick={() => retryRef.current?.()}
              className="border border-cyan/60 px-1.5 py-0.5 uppercase tracking-wider text-cyan hover:bg-cyan/15"
            >
              Retry
            </button>
          </span>
        ) : status.state === "below-min-zoom" ? (
          <button
            type="button"
            onClick={() => map.easeTo({ zoom: MIN_ZOOM, duration: 400 })}
            className="tabular-nums text-cyan underline-offset-2 hover:underline"
            title={`Zoom to Z ${MIN_ZOOM.toFixed(2)}`}
          >
            {`zoom ≥ ${MIN_ZOOM}`}
          </button>
        ) : (
          <span className="tabular-nums text-ink">{describe(status)}</span>
        )}
      </div>
    </LayerPanel>
  );
}

function describe(s: Status): string {
  switch (s.state) {
    case "hidden":
      return "layer hidden";
    case "below-min-zoom":
      return `zoom ≥ ${MIN_ZOOM}`;
    case "loading":
      return "loading…";
    case "loaded":
      return s.truncated ? `${s.count}+ (capped)` : String(s.count);
    case "error":
      return formatLayerErrorBadge(s.httpStatus);
  }
}
