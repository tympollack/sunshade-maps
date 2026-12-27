const USGS_3DEP_WMS_ENDPOINT =
  "https://elevation.nationalmap.gov/arcgis/services/3DEPElevation/ImageServer/WMSServer";

const UPSTREAM_TIMEOUT_MS = 15_000;
const ALLOWED_LAYERS = new Set(["3DEPElevation:Slope Map", "3DEPElevation:Contour 25"]);
const ALLOWED_CRS = new Set(["EPSG:3857", "CRS:84"]);
const ALLOWED_DIMENSIONS_MIN = 64;
const ALLOWED_DIMENSIONS_MAX = 1024;
const ALLOWLISTED_PARAMS = [
  "service",
  "version",
  "request",
  "layers",
  "styles",
  "crs",
  "width",
  "height",
  "format",
  "transparent",
  "bbox",
] as const;

const CACHE_CONTROL = "public, max-age=3600, s-maxage=86400";

function parseDimension(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < ALLOWED_DIMENSIONS_MIN || value > ALLOWED_DIMENSIONS_MAX) {
    return null;
  }
  return value;
}

function isValidBBox(raw: string | null): boolean {
  if (!raw) return false;
  const parts = raw.split(",");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n))) return false;
  const [minX, minY, maxX, maxY] = nums;
  return minX < maxX && minY < maxY;
}

function badRequest(error: string, code: string): Response {
  return Response.json({ error, code }, { status: 400 });
}

/**
 * GET /api/v1/tiles/usgs-3dep
 *
 * Strictly allowlisted same-origin proxy for USGS 3DEP Elevation WMS 1.3.0 GetMap PNG tiles.
 * Prevents browser CORS failures on transient upstream/CDN errors without creating an open proxy:
 * only the hardcoded National Map WMS endpoint, two allowlisted layers, and validated WMS query
 * parameters are forwarded.
 */
export async function GET(request: Request) {
  const incoming = new URL(request.url).searchParams;

  const service = incoming.get("service");
  const version = incoming.get("version");
  const reqType = incoming.get("request");
  const layers = incoming.get("layers");
  const styles = incoming.get("styles") ?? "";
  const crs = incoming.get("crs");
  const width = parseDimension(incoming.get("width"));
  const height = parseDimension(incoming.get("height"));
  const format = incoming.get("format");
  const transparent = incoming.get("transparent");
  const bbox = incoming.get("bbox");

  if (service !== "WMS") return badRequest("service must be WMS", "INVALID_SERVICE");
  if (version !== "1.3.0") return badRequest("version must be 1.3.0", "INVALID_VERSION");
  if (reqType !== "GetMap") return badRequest("request must be GetMap", "INVALID_REQUEST");
  if (!layers || !ALLOWED_LAYERS.has(layers)) return badRequest("layer is not allowlisted", "INVALID_LAYER");
  if (styles !== "") return badRequest("styles must be empty", "INVALID_STYLES");
  if (!crs || !ALLOWED_CRS.has(crs)) return badRequest("crs is not allowlisted", "INVALID_CRS");
  if (width === null || height === null) {
    return badRequest("width and height must be integers between 64 and 1024", "INVALID_DIMENSIONS");
  }
  if (format !== "image/png") return badRequest("format must be image/png", "INVALID_FORMAT");
  if (transparent !== "true" && transparent !== "false") {
    return badRequest("transparent must be true or false", "INVALID_TRANSPARENT");
  }
  if (!isValidBBox(bbox)) return badRequest("bbox must be minX,minY,maxX,maxY", "INVALID_BBOX");

  // Reconstruct exclusively from allowlisted params so arbitrary query parameters are never forwarded.
  const outgoing = new URLSearchParams();
  for (const key of ALLOWLISTED_PARAMS) {
    switch (key) {
      case "service":
        outgoing.set(key, "WMS");
        break;
      case "version":
        outgoing.set(key, "1.3.0");
        break;
      case "request":
        outgoing.set(key, "GetMap");
        break;
      case "layers":
        outgoing.set(key, layers);
        break;
      case "styles":
        outgoing.set(key, "");
        break;
      case "crs":
        outgoing.set(key, crs);
        break;
      case "width":
        outgoing.set(key, String(width));
        break;
      case "height":
        outgoing.set(key, String(height));
        break;
      case "format":
        outgoing.set(key, "image/png");
        break;
      case "transparent":
        outgoing.set(key, transparent);
        break;
      case "bbox":
        outgoing.set(key, bbox as string);
        break;
    }
  }

  const upstreamUrl = `${USGS_3DEP_WMS_ENDPOINT}?${outgoing.toString()}`;
  try {
    const upstream = await fetch(upstreamUrl, {
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      headers: { Accept: "image/png" },
    });

    if (!upstream.ok) {
      return Response.json(
        { error: "USGS 3DEP upstream returned an error", code: "UPSTREAM_ERROR", upstream_status: upstream.status },
        { status: 502 },
      );
    }

    const contentType = upstream.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().startsWith("image/png") || !upstream.body) {
      return Response.json(
        { error: "USGS 3DEP upstream did not return a PNG tile", code: "INVALID_UPSTREAM_CONTENT", upstream_status: upstream.status },
        { status: 502 },
      );
    }

    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": CACHE_CONTROL,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    const isTimeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return Response.json(
      {
        error: isTimeout ? "USGS 3DEP upstream timed out" : "Failed to reach USGS 3DEP upstream",
        code: isTimeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_UNREACHABLE",
        upstream_status: isTimeout ? 504 : null,
      },
      { status: isTimeout ? 504 : 502 },
    );
  }
}
