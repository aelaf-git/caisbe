import type { NextConfig } from "next";
import path from "path";

// Webpack dev builds use eval-based source maps and React Refresh, which need 'unsafe-eval'.
const scriptSrc =
  process.env.NODE_ENV === "development"
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
    : "script-src 'self' 'unsafe-inline'";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  {
    key: "Content-Security-Policy",
    value: `base-uri 'self'; object-src 'none'; frame-ancestors 'none'; ${scriptSrc}`,
  },
];

const nextConfig: NextConfig = {
  // The browser opens the published port as 127.0.0.1 while the dev server
  // sees a different host, so HMR and dev resources need this origin allowed.
  allowedDevOrigins: ["127.0.0.1"],
  transpilePackages: ["@caisbe/platform"],
  output: "standalone",
  // Monorepo: trace files from the repo root so standalone includes hoisted deps.
  outputFileTracingRoot: path.join(__dirname, ".."),
  turbopack: {
    root: path.join(__dirname, ".."),
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  experimental: {
    // Large chapter uploads (videos) pass through the App Router API proxy.
    proxyClientMaxBodySize: "500mb",
    serverActions: {
      bodySizeLimit: "500mb",
    },
  },
  // API proxy is handled at runtime by app/api/[...path]/route.ts (reads API_URL on Render).
};

export default nextConfig;
