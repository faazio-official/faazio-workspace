#!/usr/bin/env node
// Copy the MapLibre GL web worker out of node_modules into public/maplibre/.
//
// MapLibre derives its default worker URL from import.meta.url of the bundled library, which under
// Next (Turbopack) points at a sibling file next to a chunk Next never serves — the request hits the
// HTML 404 page and the browser refuses it ("non-JavaScript MIME type of text/html"). Serving the
// worker from public/ gives it a real static path with a JavaScript MIME type in dev and in production.
//
// Runs from predev/prebuild so the copy always matches the installed maplibre-gl version.
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(root, "node_modules", "maplibre-gl", "dist");
const workerName = "maplibre-gl-worker.mjs";
const workerPath = join(distDir, workerName);
const outDir = join(root, "public", "maplibre");
const outPath = join(outDir, workerName);

if (!existsSync(workerPath)) {
  console.error(
    `[maplibre worker] ${workerPath} is missing — run npm install first, and check that the installed maplibre-gl still ships dist/${workerName}.`,
  );
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
copyFileSync(workerPath, outPath);

// The worker is expected to be a self-contained bundle. If a future version splits sibling chunks
// out of it, copy those too so the worker never loads with a secondary 404.
const workers = [workerName];
const source = readFileSync(workerPath, "utf8");
const siblings = new Set();
for (const match of source.matchAll(/["']\.\/(maplibre-gl-[^"']+\.mjs)["']/g)) {
  const sibling = match[1];
  if (sibling === workerName) continue;
  const siblingPath = join(distDir, sibling);
  if (!existsSync(siblingPath)) {
    console.error(
      `[maplibre worker] ${workerName} references ./${sibling}, which is not in ${distDir}.`,
    );
    process.exit(1);
  }
  copyFileSync(siblingPath, join(outDir, sibling));
  siblings.add(sibling);
}
workers.push(...siblings);

const kb = Math.round(statSync(outPath).size / 1024);
console.log(
  `[maplibre worker] copied ${workers.join(", ")} to public/maplibre/ (${kb} kB) — serve it at /maplibre/${workerName}.`,
);
