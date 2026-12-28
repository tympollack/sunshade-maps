import { getServerSupabase } from "@/lib/supabase/server";
import { K_MIN_RESPONDENTS, parseCellParam } from "@/lib/valerie/sentiment";

interface TriggerRequestBody {
  h3_index_res7?: unknown;
  notes?: unknown;
}

/**
 * POST /api/v1/valerie/surge/trigger
 *
 * Records an authenticated Votary Civic Surge request for an active K-anonymous
 * cultural-civic divergence anomaly cell in `valerie.cultural_surge_triggers`.
 */
export async function POST(request: Request) {
  let body: TriggerRequestBody;
  try {
    body = (await request.json()) as TriggerRequestBody;
  } catch {
    return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  if (typeof body.h3_index_res7 !== "string") {
    return Response.json({ error: "h3_index_res7 is required" }, { status: 400 });
  }

  const parsedCell = parseCellParam(body.h3_index_res7);
  if (!parsedCell.ok) {
    return Response.json({ error: parsedCell.error }, { status: 400 });
  }

  let notes: string | null = null;
  if (body.notes !== undefined && body.notes !== null) {
    if (typeof body.notes !== "string" || body.notes.length > 500) {
      return Response.json({ error: "notes must be a string up to 500 characters" }, { status: 400 });
    }
    const trimmed = body.notes.trim();
    notes = trimmed.length > 0 ? trimmed : null;
  }

  const supabase = await getServerSupabase();
  if (!supabase) {
    return Response.json({ error: "Spatial backend is not configured" }, { status: 503 });
  }

  const { data: userData, error: authError } = await supabase.auth.getUser();
  if (authError || !userData.user) {
    return Response.json({ error: "Sign in to trigger a Votary Civic Surge" }, { status: 401 });
  }

  const { data: cell, error: cellError } = await supabase
    .schema("valerie")
    .from("cultural_sentiment_cells")
    .select("h3_index_res7,sample_density,anomaly_divergence_flag,primary_thematic_tag,weighted_favorability_w,relative_conviction_z")
    .eq("h3_index_res7", parsedCell.cell)
    .gte("sample_density", K_MIN_RESPONDENTS)
    .maybeSingle();

  if (cellError) {
    console.error("[maps-web] surge trigger cell lookup failed:", cellError.message);
    return Response.json({ error: "Failed to verify anomaly cell" }, { status: 502 });
  }

  if (!cell) {
    return Response.json({ error: "No K-anonymous cultural cell found for that H3 index" }, { status: 404 });
  }

  if (!cell.anomaly_divergence_flag) {
    return Response.json({ error: "Civic surge can only be triggered on active anomaly cells" }, { status: 409 });
  }

  const { data: inserted, error: insertError } = await supabase
    .schema("valerie")
    .from("cultural_surge_triggers")
    .insert({
      h3_index_res7: cell.h3_index_res7,
      triggered_by: userData.user.id,
      primary_thematic_tag: cell.primary_thematic_tag,
      weighted_favorability_w: cell.weighted_favorability_w,
      relative_conviction_z: cell.relative_conviction_z,
      notes,
      status: "queued",
    })
    .select("id,h3_index_res7,status,created_at")
    .single();

  if (insertError) {
    console.error("[maps-web] valerie.cultural_surge_triggers insert failed:", insertError.message);
    return Response.json({ error: "Failed to record civic surge trigger" }, { status: 502 });
  }

  return Response.json(inserted, {
    status: 201,
    headers: { "Cache-Control": "private, no-store" },
  });
}
