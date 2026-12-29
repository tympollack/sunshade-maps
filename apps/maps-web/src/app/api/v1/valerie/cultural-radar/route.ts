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

function regionKey(countryIso: string, admin1Code: string): string {
  return `${countryIso.toUpperCase()}:${admin1Code.toUpperCase()}`;
}

/**
 * GET /api/v1/valerie/cultural-radar?bbox=west,south,east,north
 * GET /api/v1/valerie/cultural-radar?h3=<res-7 cell>
 *
 * Returns K-anonymous (sample_density >= 10) cultural sentiment cells without exposing
 * raw attribute_vector embeddings, alongside per-(country_iso, admin1_code) regional
 * baselines (`parent_avg_w`) so cross-border viewports never pool unrelated regions.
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
  const filteredCells = filterKAnonymousCulturalRows(rawRows, null);

  // Build exact (country_iso, admin1_code) regional keys present in the viewport.
  const uniqueRegions = new Map<string, { countryIso: string; admin1Code: string }>();
  for (const cell of filteredCells) {
    if (!cell.country_iso || !cell.admin1_code) continue;
    const key = regionKey(cell.country_iso, cell.admin1_code);
    if (!uniqueRegions.has(key)) {
      uniqueRegions.set(key, {
        countryIso: cell.country_iso.toUpperCase(),
        admin1Code: cell.admin1_code.toUpperCase(),
      });
    }
  }

  const regionalAvgByKey = new Map<string, number>();
  if (uniqueRegions.size > 0) {
    const countries = [...new Set([...uniqueRegions.values()].map((r) => r.countryIso))];
    const admin1Codes = [...new Set([...uniqueRegions.values()].map((r) => r.admin1Code))];

    const { data: regionalData, error: regionalError } = await supabase
      .schema("valerie")
      .from("cultural_sentiment_cells")
      .select("weighted_favorability_w,country_iso,admin1_code")
      .in("country_iso", countries)
      .in("admin1_code", admin1Codes)
      .gte("sample_density", K_MIN_RESPONDENTS);

    if (regionalError) {
      console.warn("[maps-web] cultural radar regional baseline query failed:", regionalError.message);
    } else if (regionalData && regionalData.length > 0) {
      const buckets = new Map<string, number[]>();
      for (const row of regionalData) {
        const cIso = typeof row.country_iso === "string" ? row.country_iso : "";
        const a1 = typeof row.admin1_code === "string" ? row.admin1_code : "";
        const w = row.weighted_favorability_w;
        if (!cIso || !a1 || typeof w !== "number" || !Number.isFinite(w)) continue;
        const key = regionKey(cIso, a1);
        if (!uniqueRegions.has(key)) continue;
        const list = buckets.get(key) ?? [];
        list.push(w);
        buckets.set(key, list);
      }
      for (const [key, values] of buckets.entries()) {
        if (values.length > 0) {
          regionalAvgByKey.set(key, values.reduce((sum, v) => sum + v, 0) / values.length);
        }
      }
    }
  }

  const enrichedCells = filteredCells.map((cell) => {
    const key = cell.country_iso && cell.admin1_code ? regionKey(cell.country_iso, cell.admin1_code) : "";
    return {
      ...cell,
      parent_avg_w: key ? (regionalAvgByKey.get(key) ?? null) : null,
    };
  });

  // Expose top-level parent_avg_w only when all cells belong to a single region (never pooled across borders).
  const topLevelParentAvgW =
    uniqueRegions.size === 1
      ? (regionalAvgByKey.get([...uniqueRegions.keys()][0]) ?? null)
      : null;

  const payload: CulturalRadarResponse = {
    cells: enrichedCells,
    parent_avg_w: topLevelParentAvgW,
  };

  return Response.json(payload, {
    headers: { "Cache-Control": "public, max-age=30, stale-while-revalidate=60" },
  });
}
