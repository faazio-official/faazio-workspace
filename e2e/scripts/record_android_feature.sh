#!/usr/bin/env bash
# Record one Android feature clip with adb screenrecord (<=180s), pull it to the non-duplicative
# video tree, overwrite in place, and update the deduplicated e2e/videos/INDEX.md row.
#
# Usage: e2e/scripts/record_android_feature.sh <FEATURE_ID> <action-slug> [surface-dir] [duration-sec]
#   surface-dir defaults to delivery-app (e.g. delivery-app/theme-light-dark)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FEATURE_ID="${1:?feature id required (e.g. DELIV-PAYMENTQR)}"
ACTION="${2:?action slug required (e.g. cod-upi-cash)}"
SURFACE="${3:-delivery-app}"
DURATION="${4:-120}"
if ! [[ "$DURATION" =~ ^[0-9]+$ ]] || [ "$DURATION" -lt 1 ] || [ "$DURATION" -gt 180 ]; then
  echo "duration must be an integer 1..180 seconds" >&2
  exit 2
fi

SLUG="$(printf '%s' "$ACTION" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-|-$//g')"
ID="$(printf '%s' "$FEATURE_ID" | tr '[:lower:]' '[:upper:]' | sed -E 's/[^A-Z0-9_-]+/-/g')"
OUT_DIR="$ROOT/e2e/videos/$SURFACE"
FILE="$OUT_DIR/${ID}__${SLUG}.mp4"
TMP="/sdcard/${ID}__${SLUG}.mp4"
mkdir -p "$OUT_DIR"

command -v adb >/dev/null || { echo "adb not found on PATH" >&2; exit 1; }
adb shell rm -f "$TMP" || true
echo "Recording ${DURATION}s on device -> ${TMP}"
adb shell screenrecord --time-limit "$DURATION" "$TMP"
adb pull "$TMP" "$FILE"
adb shell rm -f "$TMP" || true

REL="${FILE#"$ROOT"/}"
node - "$ROOT" "$FEATURE_ID" "$ACTION" "$SURFACE" "$REL" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const [root, featureId, action, surface, relFile] = process.argv.slice(2);
const index = path.join(root, 'e2e/videos/INDEX.md');
const header = [
  '# E2E Video Index', '',
  'Non-duplicative map of feature evidence videos. Deterministic file names:',
  '`<FEATURE_ID>__<action-slug>.<ext>` — re-recording overwrites in place and replaces the row below',
  '(deduplicated by file path). Web recordings use `e2e/helpers/videoRecorder.ts` (`.webm`, Playwright);',
  'Android feature recordings use `e2e/scripts/record_android_feature.sh` (`.mp4`, `adb screenrecord`, ≤180s).',
  '', 'Binary videos are ignored by git (`e2e/videos/**/*.{webm,mp4}`); this index and the folder `.gitkeep`s are committed.',
  '', '| Feature ID | Action | Surface | File | Test | Recorded At |', '|---|---|---|---|---|---|',
];
const existing = fs.existsSync(index) ? fs.readFileSync(index, 'utf8').split('\n') : [];
const rows = existing.filter((l) => l.startsWith('| ') && !l.startsWith('| Feature ID') && !l.startsWith('|---'))
  .filter((l) => l.split('|').map((c) => c.trim())[4] !== relFile);
rows.push(`| ${featureId} | ${action} | ${surface} | ${relFile} | — | ${new Date().toISOString()} |`);
rows.sort();
fs.writeFileSync(index, [...header, ...rows, ''].join('\n'));
NODE

echo "Saved $REL and updated e2e/videos/INDEX.md"
