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
  return `${baseUrl.replace(/\/+$/, "")}/api/telemetry`;
}

function isLocalHostname(host: string): boolean {
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]"
  );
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
 * by default for the current host/environment.
 */
export function resolveMapsTelemetryConfig(): MapsTelemetryConfig {
  const configuredApi = process.env.NEXT_PUBLIC_HUB_API_URL?.trim();
  if (configuredApi) {
    return {
      endpoint: normalizeTelemetryEndpoint(configuredApi),
      enabled: true,
    };
  }

  const host = typeof window !== "undefined" ? window.location.hostname.toLowerCase() : "";
  if (isLocalHostname(host)) {
    return {
      endpoint: STAG_TELEMETRY_ENDPOINT,
      enabled: false,
    };
  }

  if (host === "maps.sunshade.icu") {
    return {
      endpoint: PROD_TELEMETRY_ENDPOINT,
      enabled: true,
    };
  }

  if (host.includes("-stag") || host.includes("staging") || host.endsWith(".vercel.app")) {
    return {
      endpoint: STAG_TELEMETRY_ENDPOINT,
      enabled: true,
    };
  }

  const configuredHub = process.env.NEXT_PUBLIC_HUB_URL?.trim();
  if (configuredHub) {
    return {
      endpoint: normalizeTelemetryEndpoint(configuredHub),
      enabled: true,
    };
  }

  return {
    endpoint: PROD_TELEMETRY_ENDPOINT,
    enabled: true,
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
