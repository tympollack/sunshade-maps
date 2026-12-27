export interface LngLat {
  lng: number;
  lat: number;
}

/** Formats a coordinate as a fixed-width surveyor readout, e.g. `39.103100° N  84.512000° W`. */
export function formatCoordinate({ lng, lat }: LngLat, precision = 6): string {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lng >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(precision)}° ${ns}  ${Math.abs(lng).toFixed(precision)}° ${ew}`;
}

/** Normalises longitude into [-180, 180) — MapLibre can report wrapped values after panning across the antimeridian. */
export function wrapLng(lng: number): number {
  const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
  return Object.is(wrapped, -0) ? 0 : wrapped;
}

const SIGNED_PAIR_RE = /^\s*([+-]?\d+(?:\.\d+)?)\s*(?:,\s*|\s+)([+-]?\d+(?:\.\d+)?)\s*$/;
const HEMISPHERE_PAIR_RE =
  /^\s*(\d+(?:\.\d+)?)\s*°?\s*([NS])\s*(?:,\s*|\s+)(\d+(?:\.\d+)?)\s*°?\s*([EW])\s*$/i;

/**
 * Parses a user-entered `lat, lng` pair (signed decimal or hemisphere-suffixed surveyor format).
 * Returns `null` when malformed or out of WGS84 range (`lat` in [-90, 90], `lng` in [-180, 180]).
 */
export function parseCoordinateInput(raw: string): LngLat | null {
  const signed = SIGNED_PAIR_RE.exec(raw);
  if (signed) {
    const lat = Number(signed[1]);
    const lng = Number(signed[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    return { lat, lng };
  }

  const hemi = HEMISPHERE_PAIR_RE.exec(raw);
  if (hemi) {
    const absLat = Number(hemi[1]);
    const ns = hemi[2].toUpperCase();
    const absLng = Number(hemi[3]);
    const ew = hemi[4].toUpperCase();
    if (!Number.isFinite(absLat) || !Number.isFinite(absLng)) return null;
    if (absLat > 90 || absLng > 180) return null;
    const lat = ns === "S" ? -absLat : absLat;
    const lng = ew === "W" ? -absLng : absLng;
    return { lat: Object.is(lat, -0) ? 0 : lat, lng: Object.is(lng, -0) ? 0 : lng };
  }

  return null;
}
