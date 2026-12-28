import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const mockGetServerSupabase = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  getServerSupabase: () => mockGetServerSupabase(),
}));

describe("POST /api/v1/valerie/surge/trigger", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects unauthenticated requests with 401", async () => {
    mockGetServerSupabase.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    });

    const res = await POST(
      new Request("http://localhost/api/v1/valerie/surge/trigger", {
        method: "POST",
        body: JSON.stringify({ h3_index_res7: "872a930f0ffffff" }),
      }),
    );
    expect(res.status).toBe(401);
  });

  it("returns 409 when cell does not have an active anomaly", async () => {
    mockGetServerSupabase.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }) },
      schema: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              gte: () => ({
                maybeSingle: async () => ({
                  data: {
                    h3_index_res7: "872a930f0ffffff",
                    sample_density: 15,
                    anomaly_divergence_flag: false,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        }),
      }),
    });

    const res = await POST(
      new Request("http://localhost/api/v1/valerie/surge/trigger", {
        method: "POST",
        body: JSON.stringify({ h3_index_res7: "872a930f0ffffff" }),
      }),
    );
    expect(res.status).toBe(409);
  });

  it("records surge trigger for active anomaly cell and returns 201", async () => {
    const insertMock = vi.fn().mockReturnValue({
      select: () => ({
        single: async () => ({
          data: {
            id: "trig-1",
            h3_index_res7: "872a930f0ffffff",
            status: "queued",
            created_at: "2026-12-28T16:00:00Z",
          },
          error: null,
        }),
      }),
    });

    mockGetServerSupabase.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }) },
      schema: () => ({
        from: (table: string) => {
          if (table === "cultural_sentiment_cells") {
            return {
              select: () => ({
                eq: () => ({
                  gte: () => ({
                    maybeSingle: async () => ({
                      data: {
                        h3_index_res7: "872a930f0ffffff",
                        sample_density: 22,
                        anomaly_divergence_flag: true,
                        primary_thematic_tag: "DOPAMINE_BURNOUT",
                        weighted_favorability_w: -1.4,
                        relative_conviction_z: 2.3,
                      },
                      error: null,
                    }),
                  }),
                }),
              }),
            };
          }
          return { insert: insertMock };
        },
      }),
    });

    const res = await POST(
      new Request("http://localhost/api/v1/valerie/surge/trigger", {
        method: "POST",
        body: JSON.stringify({ h3_index_res7: "872a930f0ffffff", notes: "Corridor distress" }),
      }),
    );
    expect(res.status).toBe(201);
    expect(insertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        h3_index_res7: "872a930f0ffffff",
        triggered_by: "user-1",
        status: "queued",
        notes: "Corridor distress",
      }),
    );
  });
});
