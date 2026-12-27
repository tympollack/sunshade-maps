import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const BASE = "https://maps.sunshade.icu/api/v1/tiles/usgs-3dep";

function validParams(overrides: Record<string, string> = {}): string {
  const params = new URLSearchParams({
    service: "WMS",
    version: "1.3.0",
    request: "GetMap",
    layers: "3DEPElevation:Contour 25",
    styles: "",
    crs: "EPSG:3857",
    width: "256",
    height: "256",
    format: "image/png",
    transparent: "true",
    bbox: "-9409214,4733470,-9404322,4738362",
    ...overrides,
  });
  return params.toString();
}

describe("GET /api/v1/tiles/usgs-3dep", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("streams allowlisted PNG tiles with public cache headers and strips unknown params", async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(pngBytes, {
        status: 200,
        headers: { "Content-Type": "image/png" },
      }),
    );

    const res = await GET(new Request(`${BASE}?${validParams({ extra: "evil", url: "https://example.com" })}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=3600, s-maxage=86400");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pngBytes);

    const calledUrl = String(fetchSpy.mock.calls[0]?.[0]);
    expect(calledUrl.startsWith("https://elevation.nationalmap.gov/arcgis/services/3DEPElevation/ImageServer/WMSServer?")).toBe(true);
    expect(calledUrl).not.toContain("evil");
    expect(calledUrl).not.toContain("example.com");
  });

  it("rejects non-allowlisted layers, invalid bboxes, and wrong WMS params with 400", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const badLayer = await GET(new Request(`${BASE}?${validParams({ layers: "3DEPElevation:None" })}`));
    expect(badLayer.status).toBe(400);

    const badFormat = await GET(new Request(`${BASE}?${validParams({ format: "text/xml" })}`));
    expect(badFormat.status).toBe(400);

    const badBbox = await GET(new Request(`${BASE}?${validParams({ bbox: "10,20,5,30" })}`));
    expect(badBbox.status).toBe(400);

    const badDim = await GET(new Request(`${BASE}?${validParams({ width: "4096" })}`));
    expect(badDim.status).toBe(400);

    const badService = await GET(new Request(`${BASE}?${validParams({ service: "WFS" })}`));
    expect(badService.status).toBe(400);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns structured 502 when upstream responds with non-PNG or error status", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("<ServiceException>err</ServiceException>", {
        status: 200,
        headers: { "Content-Type": "text/xml" },
      }),
    );
    const nonPng = await GET(new Request(`${BASE}?${validParams()}`));
    expect(nonPng.status).toBe(502);
    expect((await nonPng.json()) as { code: string }).toMatchObject({ code: "INVALID_UPSTREAM_CONTENT" });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("err", { status: 503 }));
    const errRes = await GET(new Request(`${BASE}?${validParams()}`));
    expect(errRes.status).toBe(502);
    expect((await errRes.json()) as { upstream_status: number }).toMatchObject({ upstream_status: 503 });
  });

  it("returns structured 504 on upstream timeout", async () => {
    const err = new Error("timed out");
    err.name = "TimeoutError";
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(err);

    const res = await GET(new Request(`${BASE}?${validParams()}`));
    expect(res.status).toBe(504);
    expect((await res.json()) as { code: string }).toMatchObject({ code: "UPSTREAM_TIMEOUT" });
  });
});
