import { NextResponse } from "next/server";

// Answers with the build id of the deployment that is live right now, so a long-lived tab (the
// seller app's WebView never closes) can tell that its bundle predates the server.
//
// Never cached: an edge or browser cache would report the previous deployment forever.
export const dynamic = "force-dynamic";
export const revalidate = 0;

const BUILD_ID = process.env["NEXT_PUBLIC_PORTAL_BUILD"] ?? "";

export function GET(): NextResponse {
  return NextResponse.json(
    { buildId: BUILD_ID },
    {
      headers: {
        "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
        "x-robots-tag": "noindex",
      },
    },
  );
}
