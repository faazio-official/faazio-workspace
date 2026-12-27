import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserContext, Page } from "@playwright/test";

const VIDEOS_ROOT = path.resolve(__dirname, "..", "videos");

export const MIN_STORY_VIDEO_BYTES = 20 * 1024;

export function storyVideoPath(relativePath: string): string {
  return path.isAbsolute(relativePath) ? relativePath : path.join(VIDEOS_ROOT, relativePath);
}

/** Closes the recorded page/context and moves the raw Playwright clip onto its exact story path. */
export async function finalizeStoryVideo(
  page: Page,
  context: BrowserContext,
  relativePath: string,
): Promise<{ path: string; size: number }> {
  const video = page.video();
  if (!video) throw new Error("finalizeStoryVideo requires a browser context created with recordVideo");
  await page.close();
  await context.close();
  const raw = await video.path();
  const dest = storyVideoPath(relativePath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(raw, dest);
  const rawDir = path.dirname(raw);
  if (rawDir.startsWith(os.tmpdir()) && rawDir !== path.dirname(dest)) {
    fs.rmSync(rawDir, { recursive: true, force: true });
  }
  return { path: dest, size: fs.statSync(dest).size };
}

export function isWebmFile(filePath: string): boolean {
  const fd = fs.openSync(filePath, "r");
  try {
    const head = Buffer.alloc(4);
    fs.readSync(fd, head, 0, 4, 0);
    return head.equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  } finally {
    fs.closeSync(fd);
  }
}
