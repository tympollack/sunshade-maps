"use client";

import { useEffect, useRef } from "react";
import { Map as MapLibreMap, setWorkerUrl, type MapMouseEvent } from "maplibre-gl";
import { blueprintStyle, DEFAULT_VIEW, MAP_ZOOM_LIMITS } from "@/lib/map/blueprintStyle";
import { isMapClickClaimed, onMapClickClaimed } from "@/lib/map/clickGuard";
import { wrapLng } from "@/lib/map/coordinates";
import { useInspector } from "./InspectorContext";

/**
 * Static module worker path copied from `maplibre-gl/dist` into `public/maplibre/`.
 * MapLibre v6 resolves its default worker relative to `import.meta.url`, which under
 * Next.js/Turbopack becomes a `file://` shim URL and falls back to `""` (`/` HTML).
 */
export const MAPLIBRE_WORKER_URL = "/maplibre/maplibre-gl-worker.mjs";

const CLICK_GLIDE_DELAY_MS = 220;

/**
 * Full-screen MapLibre GL canvas.
 *
 * Interaction stays responsive across scroll wheel, pinch, double-click, keyboard, and the
 * explicit HUD controls in `MapControls`. React state is updated on `moveend`/`zoomend`
 * (never per frame) so the WebGL render loop stays at display refresh rate.
 */
export function MapCanvas() {
  const containerRef = useRef<HTMLDivElement>(null);
  const { setMap, setReticle, setZoom } = useInspector();

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    setWorkerUrl(MAPLIBRE_WORKER_URL);

    const map = new MapLibreMap({
      container,
      style: blueprintStyle,
      center: DEFAULT_VIEW.center,
      zoom: DEFAULT_VIEW.zoom,
      minZoom: MAP_ZOOM_LIMITS.minZoom,
      maxZoom: MAP_ZOOM_LIMITS.maxZoom,
      scrollZoom: true,
      dragPan: true,
      doubleClickZoom: true,
      touchZoomRotate: true,
      boxZoom: true,
      keyboard: true,
      attributionControl: { compact: true },
      maxPitch: 60,
      fadeDuration: 0,
    });

    const captureCenter = () => {
      const c = map.getCenter();
      setReticle({ lng: wrapLng(c.lng), lat: c.lat });
      setZoom(map.getZoom());
    };

    // Delay single-click glide briefly and ignore multi-clicks / claimed feature clicks
    // (e.g. PatchWork cluster expansion) so those zoom animations are never cancelled.
    let clickGlideTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingClickEvent: Event | undefined;
    const cancelGlide = () => {
      clearTimeout(clickGlideTimer);
      pendingClickEvent = undefined;
    };
    const unsubscribeClaim = onMapClickClaimed((claimed) => {
      if (pendingClickEvent === claimed) cancelGlide();
    });
    const onClick = (e: MapMouseEvent) => {
      cancelGlide();
      const orig = e.originalEvent;
      if (orig.detail > 1 || isMapClickClaimed(orig)) return;
      const target = e.lngLat;
      pendingClickEvent = orig;
      clickGlideTimer = setTimeout(() => {
        if (isMapClickClaimed(orig)) return;
        pendingClickEvent = undefined;
        map.easeTo({ center: target, duration: 350 });
      }, CLICK_GLIDE_DELAY_MS);
    };
    const onDblClick = () => {
      cancelGlide();
    };

    const reportedSourceErrors = new Set<string>();
    const onError = (event: { error?: unknown; sourceId?: string }) => {
      const key = event.sourceId ?? "style";
      if (reportedSourceErrors.has(key)) return;
      reportedSourceErrors.add(key);
      console.warn(`[maps-web] map source "${key}" error (degrading gracefully):`, event.error);
    };

    map.on("load", () => {
      captureCenter();
      setMap(map);
    });
    map.on("moveend", captureCenter);
    map.on("zoomend", captureCenter);
    map.on("click", onClick);
    map.on("dblclick", onDblClick);
    map.on("error", onError);

    return () => {
      cancelGlide();
      unsubscribeClaim();
      map.off("error", onError);
      setMap(null);
      map.remove();
    };
  }, [setMap, setReticle, setZoom]);

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 h-full w-full"
      style={{ touchAction: "none" }}
      aria-label="Civic map canvas"
      role="region"
    />
  );
}
