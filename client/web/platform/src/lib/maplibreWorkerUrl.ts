// Same-origin copy of maplibre-gl's web worker, placed in public/ by scripts/copy-maplibre-worker.mjs
// (runs on predev/prebuild). MapLibre's own default resolves next to its bundled chunk, which Next
// never serves, so the worker request gets HTML instead of JavaScript.
export const MAPLIBRE_WORKER_URL = "/maplibre/maplibre-gl-worker.mjs";
