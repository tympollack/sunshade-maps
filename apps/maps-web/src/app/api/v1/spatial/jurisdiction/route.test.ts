import { beforeEach, describe, expect, it, vi } from "vitest";

const { getServerSupabaseMock } = vi.hoisted(() => ({
  getServerSupabaseMock: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  getServerSupabase: getServerSupabaseMock,
}));

vi.mock("next/server", () => ({
  after: (cb: () => void) => cb(),
}));

import { GET } from "./route";

describe("GET /api/v1/spatial/jurisdiction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 200 OK with jurisdiction data for Hamilton County coordinates", async () => {
    const rpc = vi.fn(async () => ({
      data: [{ fips_code: "39061", county_name: "Hamilton", state_code: "OH", is_registered: true }],
      error: null,
      status: 200,
    }));
    getServerSupabaseMock.mockResolvedValue({ schema: () => ({ rpc }) });

    const res = await GET(
      new Request("https://maps.sunshade.icu/api/v1/spatial/jurisdiction?lng=-84.51200&lat=39.10310"),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      jurisdiction: { fips_code: "39061", county_name: "Hamilton", state_code: "OH", is_registered: true },
    });
  });

  it("returns structured JSON error when upstream returns disabled legacy key 401", async () => {
    const rpc = vi.fn(async () => ({
      data: null,
      error: { message: "Legacy API keys are disabled", code: "UNAUTHORIZED_DISABLED_LEGACY_KEY" },
      status: 401,
    }));
    getServerSupabaseMock.mockResolvedValue({ schema: () => ({ rpc }) });

    const res = await GET(
      new Request("https://maps.sunshade.icu/api/v1/spatial/jurisdiction?lng=-84.51200&lat=39.10310"),
    );
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: "Spatial backend authentication key is disabled (rotate to sb_publishable key)",
      code: "UNAUTHORIZED_DISABLED_LEGACY_KEY",
      upstream_status: 401,
    });
  });

  it("returns structured 400 for missing or out-of-range coordinates", async () => {
    const res = await GET(new Request("https://maps.sunshade.icu/api/v1/spatial/jurisdiction?lng=200&lat=39"));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string; error: string; upstream_status: number | null };
    expect(body.code).toBe("COORDINATES_OUT_OF_RANGE");
    expect(body.upstream_status).toBeNull();
  });
});
