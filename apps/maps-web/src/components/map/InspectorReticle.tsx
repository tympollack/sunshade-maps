"use client";

import { useRef, useState, type FormEvent } from "react";
import { formatCoordinate, parseCoordinateInput } from "@/lib/map/coordinates";
import { useInspector } from "./InspectorContext";

/**
 * Inspector Reticle — fixed crosshair at the map center plus an interactive coordinate
 * readout. Clicking the readout lets the operator jump directly to a `lat, lng` coordinate.
 */
export function InspectorReticle() {
  const { map, reticle, zoom } = useInspector();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const openEditor = () => {
    if (!map) return;
    setDraft(reticle ? `${reticle.lat.toFixed(6)}, ${reticle.lng.toFixed(6)}` : "");
    setError(null);
    setEditing(true);
    requestAnimationFrame(() => inputRef.current?.select());
  };

  const closeEditor = () => {
    setEditing(false);
    setError(null);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!map) return;
    const parsed = parseCoordinateInput(draft);
    if (!parsed) {
      setError("Enter valid lat, lng (e.g. 39.1031, -84.512)");
      return;
    }
    map.easeTo({ center: [parsed.lng, parsed.lat], duration: 500 });
    closeEditor();
  };

  return (
    <>
      {/* Crosshair (purely visual; never intercepts pointer events) */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
        <div className="relative h-16 w-16">
          <span className="absolute left-1/2 top-0 h-5 w-px -translate-x-1/2 bg-cyan" />
          <span className="absolute bottom-0 left-1/2 h-5 w-px -translate-x-1/2 bg-cyan" />
          <span className="absolute left-0 top-1/2 h-px w-5 -translate-y-1/2 bg-cyan" />
          <span className="absolute right-0 top-1/2 h-px w-5 -translate-y-1/2 bg-cyan" />
          <span className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 border border-cyan" />
          <span className="absolute inset-3 border border-cornflower/60" />
        </div>
      </div>

      {/* Interactive readout — lifts above the layer stack when editing so buttons remain reachable on narrow phones */}
      <div
        className={
          editing
            ? "hud-panel pointer-events-auto absolute inset-x-4 top-20 z-30 mx-auto max-w-xs px-3 py-2 font-mono text-xs sm:inset-x-auto sm:bottom-4 sm:left-4 sm:top-auto sm:mx-0 sm:min-w-56"
            : "hud-panel pointer-events-auto absolute bottom-4 left-4 min-w-56 px-3 py-2 font-mono text-xs"
        }
      >
        <div className="hud-label">Inspector Reticle</div>

        {editing ? (
          <form onSubmit={handleSubmit} className="mt-1 space-y-1">
            <div className="flex items-center gap-1">
              <input
                ref={inputRef}
                type="text"
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") closeEditor();
                }}
                placeholder="39.1031, -84.512"
                aria-label="Jump to coordinates (lat, lng)"
                className="w-44 border border-cornflower/70 bg-navy-deep px-1.5 py-0.5 font-mono text-[11px] text-ink placeholder:text-ink-muted focus:border-cyan focus:outline-none"
              />
              <button
                type="submit"
                className="border border-cyan/70 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-cyan hover:bg-cyan/15"
              >
                Go
              </button>
              <button
                type="button"
                onClick={closeEditor}
                aria-label="Cancel coordinate jump"
                className="border border-cornflower/50 px-1.5 py-0.5 text-[10px] text-ink-muted hover:text-cyan"
              >
                ×
              </button>
            </div>
            {error && (
              <div role="alert" className="text-[10px] text-amber-300">
                {error}
              </div>
            )}
          </form>
        ) : (
          <button
            type="button"
            onClick={openEditor}
            disabled={!map}
            title="Click to jump to coordinates (lat, lng)"
            aria-label="Jump to coordinates"
            className="mt-1 block text-left tabular-nums text-ink underline-offset-2 hover:text-cyan hover:underline disabled:no-underline"
          >
            <span aria-live="polite">{reticle ? formatCoordinate(reticle) : "Acquiring…"}</span>
          </button>
        )}

        <div className="mt-0.5 tabular-nums text-ink-muted">
          Z {zoom !== null ? zoom.toFixed(2) : "--"}
        </div>
      </div>
    </>
  );
}
