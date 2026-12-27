import { describe, expect, it } from "vitest";
import { mapSpatialUpstreamError } from "./errors";

describe("mapSpatialUpstreamError", () => {
  it("flags disabled legacy API keys with explicit code and 401 upstream_status", () => {
    const mapped = mapSpatialUpstreamError("Failed to load PatchWork nodes", {
      message: "Legacy API keys are disabled",
      status: 401,
    });
    expect(mapped.status).toBe(502);
    expect(mapped.body).toEqual({
      error: "Spatial backend authentication key is disabled (rotate to sb_publishable key)",
      code: "UNAUTHORIZED_DISABLED_LEGACY_KEY",
      upstream_status: 401,
    });
  });

  it("maps timeout errors to HTTP 504", () => {
    const err = new Error("The operation timed out");
    err.name = "TimeoutError";
    const mapped = mapSpatialUpstreamError("Failed to resolve jurisdiction", err);
    expect(mapped.status).toBe(504);
    expect(mapped.body.code).toBe("UPSTREAM_TIMEOUT");
    expect(mapped.body.upstream_status).toBe(504);
  });

  it("maps PostgREST schema errors and generic failures to structured 502s", () => {
    expect(
      mapSpatialUpstreamError("Failed", { code: "PGRST106", message: "The schema must be one of the following" }, 406),
    ).toEqual({
      status: 502,
      body: {
        error: "Failed (schema not exposed)",
        code: "SCHEMA_NOT_EXPOSED",
        upstream_status: 406,
      },
    });

    expect(mapSpatialUpstreamError("Failed", { code: "XX000", message: "boom" }, 500)).toEqual({
      status: 502,
      body: {
        error: "Failed",
        code: "XX000",
        upstream_status: 500,
      },
    });
  });
});
