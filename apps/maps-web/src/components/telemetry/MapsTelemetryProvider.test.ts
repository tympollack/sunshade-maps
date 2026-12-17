import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createAnalyticsClient } from "@digitalcanopy/analytics";
import { afterEach, describe, expect, it, vi } from "vitest";

let mockPathname = "/";

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
}));

import {
  MAPS_ANALYTICS_APP_ID,
  MapsTelemetryProvider,
  resolveMapsTelemetryConfig,
  sanitizeMapsTelemetryPath,
} from "./MapsTelemetryProvider";

describe("MapsTelemetryProvider", () => {
  const originalEnv = { ...process.env };
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
    globalThis.fetch = originalFetch;
    mockPathname = "/";
  });

  function setMockHostname(hostname: string) {
    (globalThis as { window?: unknown }).window = {
      location: { hostname },
    };
  }

  it("strips deep-link query params and hashes from telemetry paths", () => {
    expect(sanitizeMapsTelemetryPath("/?node=11111111-1111-1111-1111-111111111111&lat=39.1&lng=-84.5")).toBe("/");
    expect(sanitizeMapsTelemetryPath("/explore?q=cincinnati#panel")).toBe("/explore");
    expect(sanitizeMapsTelemetryPath("  ")).toBe("/");
    expect(sanitizeMapsTelemetryPath(undefined)).toBe("/");
    expect(sanitizeMapsTelemetryPath("layers/cagis")).toBe("/layers/cagis");
    expect(sanitizeMapsTelemetryPath(`/${"a".repeat(300)}`)).toHaveLength(240);
  });

  it("enables Hub telemetry only on CORS-allowlisted SunShade hosts and local/same-origin collectors", () => {
    delete process.env.NEXT_PUBLIC_HUB_API_URL;
    delete process.env.NEXT_PUBLIC_HUB_URL;

    setMockHostname("maps.sunshade.icu");
    expect(resolveMapsTelemetryConfig()).toEqual({
      endpoint: "https://hub.sunshade.icu/api/telemetry",
      enabled: true,
    });

    setMockHostname("maps-stag.sunshade.icu");
    expect(resolveMapsTelemetryConfig()).toEqual({
      endpoint: "https://hub-stag.sunshade.icu/api/telemetry",
      enabled: true,
    });

    setMockHostname("sunshade-maps-git-feat.vercel.app");
    expect(resolveMapsTelemetryConfig()).toEqual({
      endpoint: "https://hub-stag.sunshade.icu/api/telemetry",
      enabled: false,
    });

    setMockHostname("localhost");
    expect(resolveMapsTelemetryConfig()).toEqual({
      endpoint: "https://hub-stag.sunshade.icu/api/telemetry",
      enabled: false,
    });

    setMockHostname("127.0.0.1");
    expect(resolveMapsTelemetryConfig()).toEqual({
      endpoint: "https://hub-stag.sunshade.icu/api/telemetry",
      enabled: false,
    });

    delete (globalThis as { window?: unknown }).window;
    process.env.NEXT_PUBLIC_HUB_URL = "https://hub-stag.sunshade.icu/";
    expect(resolveMapsTelemetryConfig()).toEqual({
      endpoint: "https://hub-stag.sunshade.icu/api/telemetry",
      enabled: false,
    });
  });

  it("guards NEXT_PUBLIC_HUB_API_URL against CORS-blocked Hub origins and invalid URLs", () => {
    process.env.NEXT_PUBLIC_HUB_API_URL = "https://hub-stag.sunshade.icu/";

    setMockHostname("maps-stag.sunshade.icu");
    expect(resolveMapsTelemetryConfig()).toEqual({
      endpoint: "https://hub-stag.sunshade.icu/api/telemetry",
      enabled: true,
    });

    setMockHostname("sunshade-maps-git-feat.vercel.app");
    expect(resolveMapsTelemetryConfig()).toEqual({
      endpoint: "https://hub-stag.sunshade.icu/api/telemetry",
      enabled: false,
    });

    setMockHostname("localhost");
    expect(resolveMapsTelemetryConfig()).toEqual({
      endpoint: "https://hub-stag.sunshade.icu/api/telemetry",
      enabled: false,
    });

    process.env.NEXT_PUBLIC_HUB_API_URL = "http://localhost:3001/";
    expect(resolveMapsTelemetryConfig()).toEqual({
      endpoint: "http://localhost:3001/api/telemetry",
      enabled: true,
    });

    process.env.NEXT_PUBLIC_HUB_API_URL = "/";
    expect(resolveMapsTelemetryConfig()).toEqual({
      endpoint: "/api/telemetry",
      enabled: true,
    });

    process.env.NEXT_PUBLIC_HUB_API_URL = "javascript:alert(1)";
    expect(resolveMapsTelemetryConfig()).toEqual({
      endpoint: "https://hub-stag.sunshade.icu/api/telemetry",
      enabled: false,
    });
  });

  it("renders children safely during SSR", () => {
    setMockHostname("maps.sunshade.icu");
    const html = renderToStaticMarkup(
      React.createElement(
        MapsTelemetryProvider,
        null,
        React.createElement("div", null, "maps.sunshade.icu"),
      ),
    );
    expect(html).toContain("maps.sunshade.icu");
  });

  it("dispatches cookieless pageview events without credentials and respects disabled mode", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202 });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const disabledClient = createAnalyticsClient({
      appId: MAPS_ANALYTICS_APP_ID,
      endpoint: "https://hub-stag.sunshade.icu/api/telemetry",
      enabled: false,
      offlineQueue: false,
      autoHydrate: false,
    });
    expect(disabledClient.pageview("/")).toBe(false);
    await disabledClient.teardown();
    expect(fetchMock).not.toHaveBeenCalled();

    const client = createAnalyticsClient({
      appId: MAPS_ANALYTICS_APP_ID,
      endpoint: "https://hub.sunshade.icu/api/telemetry",
      enabled: true,
      batchSize: 5,
      flushIntervalMs: 2500,
      offlineQueue: false,
      autoHydrate: false,
    });
    expect(client.pageview(sanitizeMapsTelemetryPath("/?node=1234&lat=39.1"))).toBe(true);
    await client.teardown();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://hub.sunshade.icu/api/telemetry");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("omit");
    const parsed = JSON.parse(init.body as string) as { events: Array<Record<string, unknown>> };
    expect(parsed.events[0]).toMatchObject({
      name: "pageview",
      appId: "sunshade-maps",
      path: "/",
    });
  });
});
