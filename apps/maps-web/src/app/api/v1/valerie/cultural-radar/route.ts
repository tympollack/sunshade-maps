import type { BBox } from "@/lib/gis/cagis";
import { parseBBoxParam } from "@/lib/patchwork/nodes";
import { getServerSupabase } from "@/lib/supabase/server";
import {
  filterKAnonymousCulturalRows,
  type CulturalRadarResponse,
} from "@/lib/valerie/culturalRadar";
import {
  K_MIN_RESPONDENTS,
  parseCellParam,
  viewportCells,
} from "@/lib/valerie/sentiment";

const SELECT_COLUMNS = [
  "id",
  "h3_index_res7",
  "admin1_code",
  "country_iso",
  "sample_density",
  "weighted_favorability_w",
  "relative_conviction_z",
  "variance_tau",
  "pacing_velocity",
  "desensitization_index",
  "isolation_score",
  "epistemic_confidence_pct",
  "primary_thematic_tag",
  "anomaly_divergence_flag",
  "updated_at",
].join(",");

/**
 * GET /api/v1/valerie/cultural-radar?bbox=west,south,east,north
 * GET /api/v1/valerie/cultural-radar?h3=<res-7 cell>
 *
 * Returns K-anonymous (sample_density >= 10) cultural sentiment cells without exposing
 * raw attribute_vector embeddings, alongside the parent regional average W_external.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const cellParam = params.get("h3");

  let cells: string[];
  if (cellParam !== null) {
    const parsed = parseCellParam(cellParam);
    if (!parsed.ok) {
      return Response.json({ error: parsed.error }, { status: 400 });
    }
    cells = [parsed.cell];
  } else {
    const parsedBbox = parseBBoxParam(params.get("bbox"));
    if (!parsedBbox.ok) {
      return Response.json({ error: parsedBbox.error }, { status: 400 });
    }
    const cover = viewportCells(parsedBbox.bbox as BBox);
    if (!cover.ok) {
      return Response.json({ error: cover.error }, { status: 400 });
    }
    cells = cover.cells;
  }

  const supabase = await getServerSupabase();
  if (!supabase) {
    return Response.json({ error: "Spatial backend is not configured" }, { status: 503 });
  }

  const { data, error } = await supabase
    .schema("valerie")
    .from("cultural_sentiment_cells")
    .select(SELECT_COLUMNS)
    .in("h3_index_res7", cells)
    .gte("sample_density", K_MIN_RESPONDENTS);

  if (error) {
    console.error("[maps-web] valerie.cultural_sentiment_cells query failed:", error.message);
    return Response.json({ error: "Failed to load cultural radar data" }, { status: 502 });
  }

  const rawRows = (data ?? []) as unknown as Record<string, unknown>[];
  const admin1Codes = [
    ...new Set(
      rawRows
        .map((r) => (typeof r.admin1_code === "string" ? r.admin1_code : ""))
        .filter((code) => code.length > 0),
    ),
  ];

  // Compute parent regional average W_external from K-anonymous cells in matching admin1 region(s).
  let parentAvgW: number | null = null;
  if (admin1Codes.length > 0) {
    const { data: regionalData, error: regionalError } = await supabase
      .schema("valerie")
      .from("cultural_sentiment_cells")
      .select("weighted_favorability_w,admin1_code")
      .in("admin1_code", admin1Codes)
      .gte("sample_density", K_MIN_RESPONDENTS);

    if (regionalError) {
      console.warn("[maps-web] cultural radar regional baseline query failed:", regionalError.message);
    } else if (regionalData && regionalData.length > 0) {
      const finite = regionalData
        .map((r) => r.weighted_favorability_w)
        .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
      if (finite.length > 0) {
        parentAvgW = finite.reduce((sum, v) => sum + v, 0) / finite.length;
      }
    }
  }

  const payload: CulturalRadarResponse = {
    cells: filterKAnonymousCulturalRows(rawRows, parentAvgW),
    parent_avg_w: parentAvgW,
  };

  return Response.json(payload, {
    headers: { "Cache-Control": "public, max-age=30, stale-while-revalidate=60" },
  });
}
