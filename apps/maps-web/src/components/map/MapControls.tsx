"use client";

import { useEffect, useState } from "react";
import { DEFAULT_VIEW, MAP_ZOOM_LIMITS } from "@/lib/map/blueprintStyle";
import { useInspector } from "./InspectorContext";

const BUTTON_CLASS =
  "flex h-8 w-8 items-center justify-center border border-cornflower/60 bg-navy/90 font-mono text-sm text-ink transition-colors hover:border-cyan hover:text-cyan focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[-1px] focus-visible:outline-cyan disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-cornflower/60 disabled:hover:text-ink";

/**
 * Explicit blueprint-styled zoom, compass (reset north/pitch), and reset-view controls.
 * Anchored cleanly below the top-right Operator badge so they never overlap layer panels
 * or the Inspector drawer.
 */
export function MapControls() {
  const { map, zoom } = useInspector();
  const [bearing, setBearing] = useState(0);

  useEffect(() => {
    if (!map) return;
    const syncBearing = () => setBearing(map.getBearing());
    syncBearing();
    map.on("rotateend", syncBearing);
    map.on("moveend", syncBearing);
    return () => {
      map.off("rotateend", syncBearing);
      map.off("moveend", syncBearing);
    };
  }, [map]);

  if (!map) return null;

  const canZoomIn = zoom === null || zoom < MAP_ZOOM_LIMITS.maxZoom;
  const canZoomOut = zoom === null || zoom > MAP_ZOOM_LIMITS.minZoom;

  return (
    <nav
      aria-label="Map navigation controls"
      className="pointer-events-auto absolute right-4 top-20 flex flex-col gap-1"
    >
      <div className="hud-panel flex flex-col gap-0.5 p-0.5">
        <button
          type="button"
          onClick={() => map.zoomIn({ duration: 250 })}
          disabled={!canZoomIn}
          aria-label="Zoom in"
          title="Zoom in (+)"
          className={BUTTON_CLASS}
        >
          +
        </button>
        <button
          type="button"
          onClick={() => map.zoomOut({ duration: 250 })}
          disabled={!canZoomOut}
          aria-label="Zoom out"
          title="Zoom out (−)"
          className={BUTTON_CLASS}
        >
          −
        </button>
        <button
          type="button"
          onClick={() => map.resetNorthPitch({ duration: 300 })}
          aria-label="Reset compass north"
          title="Reset north & pitch"
          className={BUTTON_CLASS}
        >
          <span
            aria-hidden="true"
            className="inline-block text-[11px] font-semibold tracking-wider text-cyan transition-transform"
            style={{ transform: `rotate(${-bearing}deg)` }}
          >
            N
          </span>
        </button>
        <button
          type="button"
          onClick={() =>
            map.flyTo({
              center: DEFAULT_VIEW.center,
              zoom: DEFAULT_VIEW.zoom,
              bearing: 0,
              pitch: 0,
              duration: 500,
            })
          }
          aria-label="Reset map view"
          title="Reset view to Hamilton County"
          className={BUTTON_CLASS}
        >
          <span aria-hidden="true" className="text-xs leading-none">
            ⌖
          </span>
        </button>
      </div>
    </nav>
  );
}
