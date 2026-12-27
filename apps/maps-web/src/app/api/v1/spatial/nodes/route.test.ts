import { beforeEach, describe, expect, it, vi } from "vitest";

const { getServerSupabaseMock } = vi.hoisted(() => ({
  getServerSupabaseMock: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  getServerSupabase: getServerSupabaseMock,
}));

import { GET } from "./route";

describe("GET /api/v1/spatial/nodes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 200 OK with a GeoJSON FeatureCollection for Hamilton County bbox", async () => {
    const rpc = vi.fn(async () => ({
      data: [],
      error: null,
      status: 200,
    }));
    getServerSupabaseMock.mockResolvedValue({ schema: () => ({ rpc }) });

    const res = await GET(
      new Request("https://maps.sunshade.icu/api/v1/spatial/nodes?bbox=-84.589248,39.073125,-84.434752,39.133070"),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: "FeatureCollection", features: [], truncated: false });
  });

  it("returns structured JSON error when Supabase RPC fails with 401", async () => {
    const rpc = vi.fn(async () => ({
      data: null,
      error: { message: "Legacy API keys are disabled" },
      status: 401,
    }));
    getServerSupabaseMock.mockResolvedValue({ schema: () => ({ rpc }) });

    const res = await GET(
      new Request("https://maps.sunshade.icu/api/v1/spatial/nodes?bbox=-84.589248,39.073125,-84.434752,39.133070"),
    );
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: "Spatial backend authentication key is disabled (rotate to sb_publishable key)",
      code: "UNAUTHORIZED_DISABLED_LEGACY_KEY",
      upstream_status: 401,
    });
  });

  it("returns structured 400 for invalid bbox", async () => {
    const res = await GET(new Request("https://maps.sunshade.icu/api/v1/spatial/nodes?bbox=bad"));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string; upstream_status: number | null };
    expect(body.code).toBe("INVALID_BBOX");
    expect(body.upstream_status).toBeNull();
  });
});
