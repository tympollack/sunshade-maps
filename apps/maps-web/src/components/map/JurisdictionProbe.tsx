"use client";

import { useEffect } from "react";
import { isAbortError } from "@/lib/gis/cagis";
import { RetryBackoff } from "@/lib/map/backoff";
import { useInspector } from "./InspectorContext";

/** Below this zoom the viewport spans too many counties for the centre to mean anything. */
const MIN_ZOOM = 9;
const DEBOUNCE_MS = 1500;
/** Skip the lookup while the centre stays within ~5 km of the last probed point. */
const MIN_MOVE_DEG = 0.05;
const MAX_FAILURES = 3;

/**
 * Headless: when the map settles, resolves the centre's county so unregistered counties get a GIS
 * discovery job queued server-side (see `/api/v1/spatial/jurisdiction`). Aborts in-flight probes
 * on pan/zoom and applies exponential backoff with a max retry cap so upstream failures never spam
 * the browser console.
 */
export function JurisdictionProbe() {
  const { map } = useInspector();

  useEffect(() => {
    if (!map) return;
    const activeMap = map;
    const backoff = new RetryBackoff({ baseDelayMs: 2_000, maxDelayMs: 16_000, maxFailures: MAX_FAILURES });
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let last: { lng: number; lat: number } | null = null;
    let disposed = false;

    const probe = () => {
      if (disposed || activeMap.getZoom() < MIN_ZOOM) return;
      if (!backoff.canAttempt()) return;
      const { lng, lat } = activeMap.getCenter().wrap();
      if (last && Math.abs(last.lng - lng) < MIN_MOVE_DEG && Math.abs(last.lat - lat) < MIN_MOVE_DEG) return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      // `last` is only advanced once the lookup SUCCEEDS, so a transient failure can retry under backoff.
      fetch(`/api/v1/spatial/jurisdiction?lng=${lng.toFixed(5)}&lat=${lat.toFixed(5)}`, { signal: current.signal })
        .then((response) => {
          if (current.signal.aborted || disposed) return;
          if (!response.ok) {
            const delay = backoff.recordFailure();
            if (backoff.failureCount === 1 || delay === null) {
              console.warn(
                delay === null
                  ? `[maps-web] jurisdiction probe failed: HTTP ${response.status} (max retries reached; pausing)`
                  : `[maps-web] jurisdiction probe failed: HTTP ${response.status} (retrying with backoff)`,
              );
            }
            return;
          }
          backoff.reset();
          last = { lng, lat };
        })
        .catch((error: unknown) => {
          if (isAbortError(error) || current.signal.aborted || disposed) return;
          const delay = backoff.recordFailure();
          if (backoff.failureCount === 1 || delay === null) {
            console.warn(
              delay === null
                ? "[maps-web] jurisdiction probe failed (max retries reached; pausing):"
                : "[maps-web] jurisdiction probe failed (retrying with backoff):",
              error,
            );
          }
        });
    };
    const schedule = () => {
      controller?.abort();
      clearTimeout(debounce);
      if (backoff.exhausted) return;
      const wait = Math.max(DEBOUNCE_MS, backoff.remainingMs());
      debounce = setTimeout(probe, wait);
    };

    activeMap.on("moveend", schedule);
    schedule();
    return () => {
      disposed = true;
      clearTimeout(debounce);
      controller?.abort();
      activeMap.off("moveend", schedule);
    };
  }, [map]);

  return null;
}
