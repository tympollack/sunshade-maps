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

  it("returns K>=10 cells without attribute_vector and computes single-region parent_avg_w", async () => {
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
      { weighted_favorability_w: -1.2, country_iso: "USA", admin1_code: "OH" },
      { weighted_favorability_w: 0.6, country_iso: "USA", admin1_code: "OH" },
      // Same admin1_code in a different country must NOT pollute USA:OH baseline.
      { weighted_favorability_w: 2.0, country_iso: "CAN", admin1_code: "OH" },
    ];

    const makeFirstChain = (rows: unknown[]) => ({
      select: () => ({
        in: () => ({
          gte: async () => ({ data: rows, error: null }),
        }),
      }),
    });
    const makeRegionalChain = (rows: unknown[]) => ({
      select: () => ({
        in: () => ({
          in: () => ({
            gte: async () => ({ data: rows, error: null }),
          }),
        }),
      }),
    });

    let call = 0;
    mockGetServerSupabase.mockResolvedValue({
      schema: () => ({
        from: () => (call++ === 0 ? makeFirstChain(cellsData) : makeRegionalChain(regionalData)),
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

  it("assigns per-(country_iso, admin1_code) baselines and nulls pooled parent_avg_w across borders", async () => {
    const cellsData = [
      {
        id: "oh",
        h3_index_res7: "872a930f0ffffff",
        admin1_code: "OH",
        country_iso: "USA",
        sample_density: 15,
        weighted_favorability_w: -1.0,
        relative_conviction_z: 1.5,
        variance_tau: 0.4,
      },
      {
        id: "ky",
        h3_index_res7: "872a930f4ffffff",
        admin1_code: "KY",
        country_iso: "USA",
        sample_density: 15,
        weighted_favorability_w: 1.0,
        relative_conviction_z: 1.5,
        variance_tau: 0.4,
      },
    ];

    const regionalData = [
      { weighted_favorability_w: -1.0, country_iso: "USA", admin1_code: "OH" },
      { weighted_favorability_w: -0.2, country_iso: "USA", admin1_code: "OH" },
      { weighted_favorability_w: 1.0, country_iso: "USA", admin1_code: "KY" },
      { weighted_favorability_w: 1.8, country_iso: "USA", admin1_code: "KY" },
    ];

    let call = 0;
    mockGetServerSupabase.mockResolvedValue({
      schema: () => ({
        from: () =>
          call++ === 0
            ? { select: () => ({ in: () => ({ gte: async () => ({ data: cellsData, error: null }) }) }) }
            : { select: () => ({ in: () => ({ in: () => ({ gte: async () => ({ data: regionalData, error: null }) }) }) }) },
      }),
    });

    const res = await GET(
      new Request("http://localhost/api/v1/valerie/cultural-radar?bbox=-84.55,39.08,-84.48,39.14"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      cells: Array<{ id: string; parent_avg_w: number | null }>;
      parent_avg_w: number | null;
    };
    expect(body.parent_avg_w).toBeNull();
    expect(body.cells.find((c) => c.id === "oh")?.parent_avg_w).toBeCloseTo(-0.6, 5);
    expect(body.cells.find((c) => c.id === "ky")?.parent_avg_w).toBeCloseTo(1.4, 5);
  });
});
