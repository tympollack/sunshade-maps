"use client";

import React, { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { AnalyticsProvider, useAnalytics } from "@digitalcanopy/analytics/react";

const PROD_TELEMETRY_ENDPOINT = "https://hub.sunshade.icu/api/telemetry";
const STAG_TELEMETRY_ENDPOINT = "https://hub-stag.sunshade.icu/api/telemetry";

export const MAPS_ANALYTICS_APP_ID = "sunshade-maps";

export interface MapsTelemetryConfig {
  endpoint: string;
  enabled: boolean;
}

function normalizeTelemetryEndpoint(baseUrl: string): string {
  if (baseUrl === "/") return "/api/telemetry";
  return `${baseUrl.replace(/\/+$/, "")}/api/telemetry`;
}

/**
 * Hub's public-edge CORS allowlist only permits `https://maps.sunshade.icu` and
 * `https://maps-stag.sunshade.icu`. Localhost and `*.vercel.app` previews are
 * intentionally excluded there so browsers would block cross-origin POSTs to Hub.
 */
function isAllowedMapsOriginForHub(host: string): boolean {
  return host === "maps.sunshade.icu" || host === "maps-stag.sunshade.icu";
}

function isHubOriginEndpoint(endpoint: string): boolean {
  if (endpoint.startsWith("/")) return false;
  try {
    const parsed = new URL(endpoint);
    const targetHost = parsed.hostname.toLowerCase();
    return targetHost === "hub.sunshade.icu" || targetHost === "hub-stag.sunshade.icu";
  } catch {
    return false;
  }
}

function isSupportedEndpoint(endpoint: string): boolean {
  if (endpoint.startsWith("/")) return true;
  try {
    const parsed = new URL(endpoint);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Strips query parameters and hash fragments so deep-link coordinates and
 * node IDs are never transmitted in cookieless pageview telemetry.
 */
export function sanitizeMapsTelemetryPath(pathname: string | null | undefined): string {
  const withoutQueryOrHash = (pathname ?? "/").split(/[?#]/, 1)[0].trim();
  if (!withoutQueryOrHash) return "/";
  const normalized = withoutQueryOrHash.startsWith("/")
    ? withoutQueryOrHash
    : `/${withoutQueryOrHash}`;
  return normalized.slice(0, 240);
}

/**
 * Resolves the Hub `/api/telemetry` endpoint and whether telemetry is enabled
 * for the current host/environment. Telemetry is only enabled for Hub-hosted
 * endpoints on CORS-allowlisted SunShade domains (`maps.sunshade.icu` and
 * `maps-stag.sunshade.icu`), or on other origins when `NEXT_PUBLIC_HUB_API_URL`
 * points to a same-origin or local collector.
 */
export function resolveMapsTelemetryConfig(): MapsTelemetryConfig {
  const host = typeof window !== "undefined" ? window.location.hostname.toLowerCase() : "";
  const configuredApi = process.env.NEXT_PUBLIC_HUB_API_URL?.trim();

  if (configuredApi) {
    const endpoint = normalizeTelemetryEndpoint(configuredApi);
    if (!isSupportedEndpoint(endpoint)) {
      return { endpoint: STAG_TELEMETRY_ENDPOINT, enabled: false };
    }
    if (!host) {
      return { endpoint, enabled: false };
    }
    const enabled = isHubOriginEndpoint(endpoint) ? isAllowedMapsOriginForHub(host) : true;
    return { endpoint, enabled };
  }

  if (host === "maps.sunshade.icu") {
    return {
      endpoint: PROD_TELEMETRY_ENDPOINT,
      enabled: true,
    };
  }

  if (host === "maps-stag.sunshade.icu") {
    return {
      endpoint: STAG_TELEMETRY_ENDPOINT,
      enabled: true,
    };
  }

  if (host) {
    // Localhost, LAN IPs, and *.vercel.app previews are not in Hub's CORS allowlist.
    return {
      endpoint: STAG_TELEMETRY_ENDPOINT,
      enabled: false,
    };
  }

  const configuredHub = process.env.NEXT_PUBLIC_HUB_URL?.trim();
  if (configuredHub) {
    const endpoint = normalizeTelemetryEndpoint(configuredHub);
    if (isSupportedEndpoint(endpoint)) {
      return { endpoint, enabled: false };
    }
  }

  return {
    endpoint: PROD_TELEMETRY_ENDPOINT,
    enabled: false,
  };
}

function MapsRoutePageviewTracker() {
  const pathname = usePathname() || "/";
  const analytics = useAnalytics();

  useEffect(() => {
    analytics.pageview(sanitizeMapsTelemetryPath(pathname));
  }, [analytics, pathname]);

  return null;
}

export function MapsTelemetryProvider({ children }: { children: React.ReactNode }) {
  const [config] = useState<MapsTelemetryConfig>(() => resolveMapsTelemetryConfig());

  return (
    <AnalyticsProvider
      appId={MAPS_ANALYTICS_APP_ID}
      endpoint={config.endpoint}
      enabled={config.enabled}
      batchSize={5}
      flushIntervalMs={2500}
    >
      <MapsRoutePageviewTracker />
      {children}
    </AnalyticsProvider>
  );
}
