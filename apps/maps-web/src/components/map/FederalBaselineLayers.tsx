"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import {
  FEDERAL_LAYERS,
  defaultFederalVisibility,
  type FederalLayerConfig,
  type FederalLayerId,
} from "@/lib/gis/federal";
import { extractHttpStatus, formatLayerErrorBadge } from "@/lib/map/layerHealth";
import { LayerPanel } from "@/components/hud/LayerPanel";
import { useInspector } from "./InspectorContext";

/**
 * Rasters sit beneath every vector/extrusion overlay and beneath the basemap's text labels.
 * Overlays that mount later are added on top of whatever exists, so the first symbol layer is the
 * anchor when no overlay is present yet (federal rasters mount first).
 */
const ABOVE_CANDIDATES = ["valerie-sentiment-extrusion", "cagis-zoning-fill"] as const;

function firstExisting(map: MapLibreMap): string | undefined {
  const overlay = ABOVE_CANDIDATES.find((id) => map.getLayer(id));
  if (overlay) return overlay;
  return map.getStyle()?.layers?.find((layer) => layer.type === "symbol")?.id;
}

interface LayerErrorState {
  httpStatus: number | null;
}

/** Adds one federal raster feed to the map while `enabled`, removing it on disable/unmount. */
function FederalRasterLayer({
  map,
  config,
  enabled,
  reloadToken,
  onError,
  onClearError,
}: {
  map: MapLibreMap;
  config: FederalLayerConfig;
  enabled: boolean;
  reloadToken: number;
  onError: (id: FederalLayerId, httpStatus: number | null) => void;
  onClearError: (id: FederalLayerId) => void;
}) {
  useEffect(() => {
    if (!enabled) {
      onClearError(config.id);
      return;
    }
    const sourceId = `federal-${config.id}`;
    const layerId = `federal-${config.id}-raster`;
    let hadError = false;

    onClearError(config.id);

    map.addSource(sourceId, {
      type: "raster",
      tiles: [config.tileUrl],
      tileSize: config.tileSize,
      minzoom: config.minZoom,
      maxzoom: config.maxZoom,
      attribution: config.attribution,
    });
    map.addLayer(
      { id: layerId, type: "raster", source: sourceId, paint: { "raster-opacity": config.opacity } },
      firstExisting(map),
    );

    const handleError = (event: { sourceId?: string; error?: unknown }) => {
      if (event.sourceId !== sourceId) return;
      hadError = true;
      onError(config.id, extractHttpStatus(event.error));
    };
    const handleSourceData = (event: { sourceId?: string; isSourceLoaded?: boolean }) => {
      if (event.sourceId !== sourceId || !event.isSourceLoaded || !hadError) return;
      hadError = false;
      onClearError(config.id);
    };

    map.on("error", handleError);
    map.on("sourcedata", handleSourceData);

    return () => {
      map.off("error", handleError);
      map.off("sourcedata", handleSourceData);
      // The map may already be torn down (MapCanvas removes it on unmount).
      if (!map.getStyle()) return;
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
    };
  }, [map, config, enabled, reloadToken, onError, onClearError]);

  return null;
}

/**
 * Nationwide federal baselines — FEMA flood hazard zones and USGS 3DEP terrain slope / contours.
 * These feeds need no per-county registry entry, so they work everywhere the map is panned.
 */
export function FederalBaselineLayers() {
  const { map, zoom } = useInspector();
  const [visible, setVisible] = useState<Record<FederalLayerId, boolean>>(defaultFederalVisibility);
  const [errors, setErrors] = useState<Partial<Record<FederalLayerId, LayerErrorState>>>({});
  const [reloadTokens, setReloadTokens] = useState<Record<FederalLayerId, number>>({
    flood: 0,
    slope: 0,
    contours: 0,
  });
  const reportedRef = useRef<Set<FederalLayerId>>(new Set());

  const handleError = useCallback((id: FederalLayerId, httpStatus: number | null) => {
    setErrors((prev) => {
      if (prev[id] && prev[id]?.httpStatus === httpStatus) return prev;
      if (!reportedRef.current.has(id)) {
        reportedRef.current.add(id);
      }
      return { ...prev, [id]: { httpStatus } };
    });
  }, []);

  const handleClearError = useCallback((id: FederalLayerId) => {
    reportedRef.current.delete(id);
    setErrors((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const retryLayer = (id: FederalLayerId) => {
    handleClearError(id);
    setReloadTokens((prev) => ({ ...prev, [id]: prev[id] + 1 }));
  };

  if (!map) return null;

  return (
    <>
      {FEDERAL_LAYERS.map((config) => (
        <FederalRasterLayer
          key={config.id}
          map={map}
          config={config}
          enabled={visible[config.id]}
          reloadToken={reloadTokens[config.id]}
          onError={handleError}
          onClearError={handleClearError}
        />
      ))}
      <LayerPanel interactive>
        <div className="hud-label">Federal baselines</div>
        <ul className="mt-1 space-y-1">
          {FEDERAL_LAYERS.map((config) => {
            const enabled = visible[config.id];
            const outOfRange = enabled && zoom !== null && zoom < config.minZoom;
            const layerError = enabled ? errors[config.id] : undefined;
            return (
              <li key={config.id} className="space-y-0.5">
                <div className="flex items-center justify-between gap-2 text-ink-muted">
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) => setVisible((prev) => ({ ...prev, [config.id]: e.target.checked }))}
                    />
                    {config.label}
                  </label>
                  {outOfRange && (
                    <button
                      type="button"
                      onClick={() => map.easeTo({ zoom: config.minZoom, duration: 400 })}
                      className="tabular-nums text-cyan underline-offset-2 hover:underline"
                      title={`Zoom to Z ${config.minZoom.toFixed(2)}`}
                    >
                      {`zoom ≥ ${config.minZoom}`}
                    </button>
                  )}
                </div>
                {layerError && (
                  <div className="flex items-center justify-between gap-2 pl-5 text-[10px]">
                    <span className="border border-amber-400/50 bg-amber-950/50 px-1.5 py-0.5 text-amber-300">
                      {formatLayerErrorBadge(layerError.httpStatus)}
                    </span>
                    <button
                      type="button"
                      onClick={() => retryLayer(config.id)}
                      className="border border-cyan/60 px-1.5 py-0.5 uppercase tracking-wider text-cyan hover:bg-cyan/15"
                    >
                      Retry
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </LayerPanel>
    </>
  );
}
