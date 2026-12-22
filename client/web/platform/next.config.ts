import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

// Build identity, inlined into both the server bundle and the client bundle. `/api/version` reports
// it and the client compares it with the id it was compiled with, so a tab can notice a new
// deployment without a manual reload. CI/hosting may pin it; otherwise the commit, else a stamp.
const buildId =
  process.env["NEXT_PUBLIC_PORTAL_BUILD"] ??
  process.env["GITHUB_SHA"] ??
  `local-${Date.now()}`;

const nextConfig: NextConfig = {
  allowedDevOrigins: ["*.vercel.run"],
  env: { NEXT_PUBLIC_PORTAL_BUILD: buildId },
  // The portal renders real catalogue photos with plain <img> so the UI matches
  // the Vite reference byte-for-byte; image optimisation is intentionally off.
  images: { unoptimized: true },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // Build identity so the Wave 1 deploy check (scripts/check-wave1-deploy.sh) can confirm a
          // new build actually went out and clients can compare against their compiled NEXT_PUBLIC_*.
          { key: "X-Build-SHA", value: buildId },
        ],
      },
    ];
  },
  // Account security moved into Settings (the standalone superadmin Security page was removed).
  // Keep old bookmarks working instead of 404ing.
  async redirects() {
    return [
      { source: "/admin/super/security", destination: "/admin/super/settings", permanent: true },
      // The seller Business Hub was folded into the seller console (Home = analytics). Old bookmarks
      // and already-delivered push/notification links keep resolving instead of 404ing.
      { source: "/seller/hub", destination: "/seller/analytics", permanent: true },
      // Manual allocation moved into Settings → Zones as its Dispatch tab. Temporary first, so old
      // bookmarks, cached tabs and already-delivered notification links land on the board instead
      // of 404ing; flip to permanent once nothing links to the old path.
      {
        source: "/admin/super/delivery/manual-allocation",
        destination: "/admin/super/zones?tab=dispatch",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;

initOpenNextCloudflareForDev();
