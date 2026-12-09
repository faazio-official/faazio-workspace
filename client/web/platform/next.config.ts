import type { NextConfig } from "next";

// Build identity, inlined into both the server bundle and the client bundle. `/api/version` reports
// it and the client compares it with the id it was compiled with, so a tab can notice a new
// deployment without a manual reload. CI/hosting may pin it; otherwise the commit, else a stamp.
const buildId =
  process.env["NEXT_PUBLIC_PORTAL_BUILD"] ??
  process.env["VERCEL_GIT_COMMIT_SHA"] ??
  process.env["RENDER_GIT_COMMIT"] ??
  process.env["GITHUB_SHA"] ??
  `local-${Date.now()}`;

const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_PORTAL_BUILD: buildId },
  allowedDevOrigins: ["*.vercel.run"],
  // The portal renders real catalogue photos with plain <img> so the UI matches
  // the Vite reference byte-for-byte; image optimisation is intentionally off.
  images: { unoptimized: true },
  // Account security moved into Settings (the standalone superadmin Security page was removed).
  // Keep old bookmarks working instead of 404ing.
  async redirects() {
    return [
      { source: "/admin/super/security", destination: "/admin/super/settings", permanent: true },
      // The seller Business Hub was folded into the seller console (Home = analytics). Old bookmarks
      // and already-delivered push/notification links keep resolving instead of 404ing.
      { source: "/seller/hub", destination: "/seller/analytics", permanent: true },
      // The standalone Banners publisher was folded into the SDUI Studio (one hero authority).
      { source: "/admin/super/banners", destination: "/admin/super/sdui", permanent: true },
    ];
  },
};

export default nextConfig;