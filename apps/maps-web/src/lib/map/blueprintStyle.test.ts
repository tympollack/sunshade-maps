import { describe, expect, it } from "vitest";
import { BASEMAP_RASTER_TILES, DEFAULT_VIEW, MAP_ZOOM_LIMITS, blueprintStyle } from "./blueprintStyle";

describe("blueprintStyle", () => {
  it("configures sensible zoom limits around the default Hamilton County view", () => {
    expect(MAP_ZOOM_LIMITS.minZoom).toBe(4);
    expect(MAP_ZOOM_LIMITS.maxZoom).toBe(20);
    expect(DEFAULT_VIEW.zoom).toBeGreaterThanOrEqual(MAP_ZOOM_LIMITS.minZoom);
    expect(DEFAULT_VIEW.zoom).toBeLessThanOrEqual(MAP_ZOOM_LIMITS.maxZoom);
  });

  it("includes a dark raster basemap underlay beneath vector layers", () => {
    expect(BASEMAP_RASTER_TILES.length).toBeGreaterThan(0);
    expect(blueprintStyle.sources["basemap-raster"]).toMatchObject({
      type: "raster",
      tiles: [...BASEMAP_RASTER_TILES],
    });
    const layerIds = blueprintStyle.layers.map((l) => l.id);
    const rasterIdx = layerIds.indexOf("basemap-raster-layer");
    const roadIdx = layerIds.indexOf("road-major");
    expect(rasterIdx).toBeGreaterThan(0);
    expect(roadIdx).toBeGreaterThan(rasterIdx);
  });
});
