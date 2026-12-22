import type { NextConfig } from "next";
import { createNextSecurityHeaders } from "@digitalcanopy/security/next";
import { createSunshadeCspDirectives } from "@digitalcanopy/security";

const cspDirectives = createSunshadeCspDirectives({
  environment: "production",
  additionalConnectSrc: [
    "https://*.sunshade.icu",
    "wss://*.sunshade.icu",
    "https://tiles.openfreemap.org",
    "https://cagisonline.hamilton-co.org",
    "https://elevation.nationalmap.gov",
    "https://hazards.fema.gov",
  ],
  additionalFontSrc: ["https://tiles.openfreemap.org"],
});

const nextConfig: NextConfig = {
  // Workspace packages ship TypeScript sources.
  transpilePackages: ["@sunshade/spatial"],
  async headers() {
    return createNextSecurityHeaders({
      environment: "production",
      csp: cspDirectives,
      cspReportOnly: process.env.SECURITY_CSP_REPORT_ONLY !== "false",
      hsts: true,
    });
  },
};

export default nextConfig;
