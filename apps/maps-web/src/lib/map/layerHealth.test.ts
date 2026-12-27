import { describe, expect, it } from "vitest";
import { extractHttpStatus, formatLayerErrorBadge } from "./layerHealth";

describe("layerHealth", () => {
  it("formats offline badges with HTTP status codes when known", () => {
    expect(formatLayerErrorBadge(502)).toBe("502 · Offline");
    expect(formatLayerErrorBadge(504)).toBe("504 · Offline");
    expect(formatLayerErrorBadge(null)).toBe("Layer Error");
    expect(formatLayerErrorBadge(undefined)).toBe("Layer Error");
  });

  it("extracts HTTP status codes from error objects and messages", () => {
    expect(extractHttpStatus({ status: 502 })).toBe(502);
    expect(extractHttpStatus(new Error("Node API responded with HTTP 503"))).toBe(503);
    expect(extractHttpStatus("network down")).toBeNull();
    expect(extractHttpStatus(null)).toBeNull();
  });
});
