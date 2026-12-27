import { getServerSupabase } from "@/lib/supabase/server";
import { SPATIAL_RPC_TIMEOUT_MS, mapSpatialUpstreamError } from "@/lib/supabase/errors";
import {
  NODES_MAX_ROWS,
  nodesToFeatureCollection,
  parseBBoxParam,
  type NodeRow,
} from "@/lib/patchwork/nodes";

/**
 * GET /api/v1/spatial/nodes?bbox=west,south,east,north
 *
 * Verified PatchWork nodes intersecting the bounding box (PostGIS ST_MakeEnvelope via the
 * `patchwork.nodes_in_bbox` RPC), with NOW()-relative decay state computed in the database.
 * Public civic data only: no user ids, image keys or report content are returned.
 */
export async function GET(request: Request) {
  const parsed = parseBBoxParam(new URL(request.url).searchParams.get("bbox"));
  if (!parsed.ok) {
    return Response.json({ error: parsed.error, code: "INVALID_BBOX", upstream_status: null }, { status: 400 });
  }

  const supabase = await getServerSupabase();
  if (!supabase) {
    return Response.json(
      { error: "Spatial backend is not configured", code: "BACKEND_UNCONFIGURED", upstream_status: null },
      { status: 503 },
    );
  }

  const [west, south, east, north] = parsed.bbox;
  try {
    const query = supabase.schema("patchwork").rpc("nodes_in_bbox", {
      p_west: west,
      p_south: south,
      p_east: east,
      p_north: north,
      // One row over the cap acts as a probe: its presence proves more nodes exist than returned.
      p_limit: NODES_MAX_ROWS + 1,
    });
    const signal = AbortSignal.timeout(SPATIAL_RPC_TIMEOUT_MS);
    const builder = query as typeof query & { abortSignal?: (s: AbortSignal) => typeof query };
    const result = typeof builder.abortSignal === "function" ? await builder.abortSignal(signal) : await query;
    const { data, error, status } = result;

    if (error) {
      console.error("[maps-web] patchwork.nodes_in_bbox failed:", error.message);
      const mapped = mapSpatialUpstreamError("Failed to load PatchWork nodes", error, status);
      return Response.json(mapped.body, { status: mapped.status, headers: { "Cache-Control": "no-store" } });
    }

    const rows = (data ?? []) as NodeRow[];
    return Response.json(nodesToFeatureCollection(rows), {
      // Decay colours depend on NOW(); keep browser reuse short and never share across users.
      headers: { "Cache-Control": "private, max-age=15" },
    });
  } catch (error) {
    console.error("[maps-web] patchwork.nodes_in_bbox threw:", error instanceof Error ? error.message : error);
    const mapped = mapSpatialUpstreamError("Failed to load PatchWork nodes", error);
    return Response.json(mapped.body, { status: mapped.status, headers: { "Cache-Control": "no-store" } });
  }
}
