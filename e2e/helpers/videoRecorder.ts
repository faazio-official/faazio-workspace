import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';

/**
 * Deterministic Playwright video recorder for feature evidence.
 *
 *   const rec = await startRecording(context, { featureId: 'CUST-HOME', action: 'empty-state' });
 *   await rec.pages[0].goto(route);
 *   await stopRecording(rec, { surface: 'customer-app', featureId: 'CUST-HOME', action: 'empty-state' });
 *
 * Output: e2e/videos/<surface-dir>/<FEATURE_ID>__<action-slug>.webm (overwrites in place) and a
 * deduplicated row in e2e/videos/INDEX.md keyed by file path.
 */

const VIDEOS_ROOT = path.resolve(process.cwd(), 'e2e/videos');
const INDEX = path.join(VIDEOS_ROOT, 'INDEX.md');

export type VideoSurface =
  | 'public-landing'
  | 'customer-app'
  | 'seller-web'
  | 'seller-webshell-android'
  | 'delivery-app'
  | 'delivery-app/incentives-offers'
  | 'delivery-app/cod-upi-cash-qr'
  | 'delivery-app/theme-light-dark'
  | 'admin-portals'
  | 'cross-platform-journeys';

export interface RecordingSpec {
  featureId: string;
  action: string;
  surface: VideoSurface;
  testFile?: string;
}

export interface ActiveRecording {
  context: BrowserContext;
  size: { width: number; height: number };
  spec: RecordingSpec;
}

export function slugAction(action: string): string {
  return action.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'action';
}

export function videoFileName(featureId: string, action: string, ext: 'webm' | 'mp4' = 'webm'): string {
  const id = featureId.toUpperCase().replace(/[^A-Z0-9_-]+/g, '-');
  return `${id}__${slugAction(action)}.${ext}`;
}

export function videoPathFor(spec: RecordingSpec, ext: 'webm' | 'mp4' = 'webm'): string {
  return path.join(VIDEOS_ROOT, spec.surface, videoFileName(spec.featureId, spec.action, ext));
}

export async function startRecording(
  context: BrowserContext,
  spec: RecordingSpec,
  size = { width: 1280, height: 800 },
): Promise<ActiveRecording> {
  // Playwright only records pages created via newPage after video options are present on the context.
  // Callers that already have a context should create it with recordVideo; we still verify the flag.
  const opts = (context as unknown as { _options?: { recordVideo?: unknown } })._options;
  if (!opts?.recordVideo) {
    throw new Error('startRecording requires browser.newContext({ recordVideo: { dir } })');
  }
  await context.setViewportSize?.(size);
  return { context, size, spec };
}

export async function stopRecording(rec: ActiveRecording, page?: Page): Promise<string | null> {
  const target = videoPathFor(rec.spec, 'webm');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const p = page ?? rec.context.pages()[0];
  if (!p) return null;
  const video = p.video();
  if (!video) return null;
  await p.close();
  await video.saveAs(target); // overwrite in place
  updateVideoIndex({ ...rec.spec, file: path.relative(process.cwd(), target) });
  return target;
}

export function updateVideoIndex(row: RecordingSpec & { file: string; recordedAt?: string }): void {
  fs.mkdirSync(VIDEOS_ROOT, { recursive: true });
  const header = [
    '# E2E Video Index',
    '',
    'Non-duplicative map of feature evidence videos. Deterministic file names:',
    '`<FEATURE_ID>__<action-slug>.<ext>` — re-recording overwrites in place and replaces the row below',
    '(deduplicated by file path). Web recordings use `e2e/helpers/videoRecorder.ts` (`.webm`, Playwright);',
    'Android feature recordings use `e2e/scripts/record_android_feature.sh` (`.mp4`, `adb screenrecord`, ≤180s).',
    '',
    'Binary videos are ignored by git (`e2e/videos/**/*.{webm,mp4}`); this index and the folder `.gitkeep`s are committed.',
    '',
    '| Feature ID | Action | Surface | File | Test | Recorded At |',
    '|---|---|---|---|---|---|',
  ];
  const existing = fs.existsSync(INDEX) ? fs.readFileSync(INDEX, 'utf8').split('\n') : [];
  const rows = existing.filter((l) => l.startsWith('| ') && !l.startsWith('| Feature ID') && !l.startsWith('|---'));
  const fileKey = row.file.replace(/\\/g, '/');
  const next = rows.filter((l) => {
    const cols = l.split('|').map((c) => c.trim());
    return cols[4] !== fileKey;
  });
  const recordedAt = row.recordedAt ?? new Date().toISOString();
  next.push(`| ${row.featureId} | ${row.action} | ${row.surface} | ${fileKey} | ${row.testFile ?? '—'} | ${recordedAt} |`);
  next.sort();
  fs.writeFileSync(INDEX, [...header, ...next, ''].join('\n'));
}
