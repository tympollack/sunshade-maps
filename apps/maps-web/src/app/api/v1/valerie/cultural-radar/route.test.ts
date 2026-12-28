import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const mockGetServerSupabase = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  getServerSupabase: () => mockGetServerSupabase(),
}));

describe("GET /api/v1/valerie/cultural-radar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects invalid h3 param with 400", async () => {
    const res = await GET(new Request("http://localhost/api/v1/valerie/cultural-radar?h3=bad"));
    expect(res.status).toBe(400);
  });

  it("returns 503 when supabase is unconfigured", async () => {
    mockGetServerSupabase.mockResolvedValue(null);
    const res = await GET(
      new Request("http://localhost/api/v1/valerie/cultural-radar?h3=872a930f0ffffff"),
    );
    expect(res.status).toBe(503);
  });

  it("returns K>=10 cells without attribute_vector and computes parent_avg_w", async () => {
    const cellsData = [
      {
        id: "cell-1",
        h3_index_res7: "872a930f0ffffff",
        admin1_code: "OH",
        country_iso: "USA",
        sample_density: 18,
        weighted_favorability_w: -1.2,
        relative_conviction_z: 2.1,
        variance_tau: 0.65,
        pacing_velocity: 78,
        desensitization_index: 64,
        isolation_score: 70,
        epistemic_confidence_pct: 86,
        primary_thematic_tag: "DOPAMINE_BURNOUT",
        anomaly_divergence_flag: true,
        updated_at: "2026-12-28T16:00:00Z",
      },
      // Defense-in-depth: sparse row must be filtered out even if upstream returns it.
      {
        id: "cell-sparse",
        h3_index_res7: "872a930f4ffffff",
        admin1_code: "OH",
        country_iso: "USA",
        sample_density: 4,
        weighted_favorability_w: 0.5,
        relative_conviction_z: 1.0,
        variance_tau: 0.2,
      },
    ];

    const regionalData = [
      { weighted_favorability_w: -1.2, admin1_code: "OH" },
      { weighted_favorability_w: 0.6, admin1_code: "OH" },
    ];

    const makeChain = (rows: unknown[]) => ({
      select: () => ({
        in: () => ({
          gte: async () => ({ data: rows, error: null }),
        }),
      }),
    });

    let call = 0;
    mockGetServerSupabase.mockResolvedValue({
      schema: () => ({
        from: () => makeChain(call++ === 0 ? cellsData : regionalData),
      }),
    });

    const res = await GET(
      new Request("http://localhost/api/v1/valerie/cultural-radar?h3=872a930f0ffffff"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      cells: Array<{ h3_index_res7: string; parent_avg_w: number | null; attribute_vector?: unknown }>;
      parent_avg_w: number | null;
    };
    expect(body.cells).toHaveLength(1);
    expect(body.cells[0].h3_index_res7).toBe("872a930f0ffffff");
    expect(body.cells[0].attribute_vector).toBeUndefined();
    expect(body.parent_avg_w).toBeCloseTo(-0.3, 5);
    expect(body.cells[0].parent_avg_w).toBeCloseTo(-0.3, 5);
  });
});
