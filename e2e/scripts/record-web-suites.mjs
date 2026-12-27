// Records local-only web portal suites with real Chromium video (Playwright).
// Usage: source e2e/artifacts/test-env.sh; source e2e/artifacts/live.env; source e2e/artifacts/e2e-roles.env 2>/dev/null
//        node e2e/scripts/record-web-suites.mjs
// Env: ROLE_PW (district admin password from e2e/artifacts/e2e-roles.md), OUT_DIR optional.
import { chromium } from '/media/faizal-basha/Codespace/faazio-workspace/e2e/node_modules/playwright/index.mjs';
import { mkdirSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';

if (process.env.LOCAL_E2E_MODE !== 'true') {
  console.error('[record] LOCAL_E2E_MODE=true is required');
  process.exit(1);
}
const base = process.env.E2E_PORTAL_URL || 'http://127.0.0.1:3100';
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(base)) {
  console.error('[record] refusing non-local portal URL');
  process.exit(1);
}
const outRoot = process.env.OUT_DIR || '/media/faizal-basha/Codespace/faazio-workspace/e2e/videos/2026-12-23-e2e-suites';
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  slowMo: 220,
  args: ['--autoplay-policy=no-user-gesture-required'],
});
const report = [];

const audioMonitor = (() => {
  try {
    return `${execFileSync('pactl', ['get-default-sink'], { encoding: 'utf8' }).trim()}.monitor`;
  } catch {
    return null;
  }
})();

function muxWithAudio(videoPath, audioPath, outPath) {
  if (!audioMonitor) return false;
  try {
    execFileSync('bash', ['e2e/scripts/mux-audio.sh', videoPath, audioPath, outPath], { stdio: 'pipe' });
    return statSync(outPath).size > 0;
  } catch (err) {
    console.error(`[record] mux failed for ${outPath}: ${err.message}`);
    return false;
  }
}

async function login(page, email, password) {
  await page.goto(base + '/login', { waitUntil: 'commit' });
  await page.waitForSelector('#email', { timeout: 60000 });
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 45000 });
  await page.waitForTimeout(1200);
}

async function recordSuite(name, viewport, email, password, routes) {
  const dir = `${outRoot}/${name}`;
  mkdirSync(dir, { recursive: true });
  const ctx = await browser.newContext({
    viewport,
    recordVideo: { dir: `/tmp/e2e-video-${Date.now()}`, size: viewport },
  });
  const audioPath = `${dir}/audio.wav`;
  let audioProc = null;
  if (audioMonitor) {
    audioProc = spawn('pw-record', ['--target=' + audioMonitor, audioPath], { stdio: 'ignore' });
  }
  const page = await ctx.newPage();
  page.setDefaultNavigationTimeout(60000);
  await login(page, email, password);
  const visited = [];
  for (const route of routes) {
    await page.goto(base + route, { waitUntil: 'commit' });
    await page.waitForTimeout(3500);
    const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300);
    await page.screenshot({ path: `${dir}/${route.replaceAll('/', '_')}.png` });
    visited.push({ route, url: page.url(), sample: text });
  }
  const video = page.video();
  await ctx.close();
  if (audioProc && audioProc.exitCode === null) {
    await new Promise((resolve) => {
      audioProc.once('exit', resolve);
      audioProc.kill('SIGTERM');
    });
  }
  const videoPath = `${dir}/${viewport.width < 500 ? 'mobile' : 'desktop'}.mp4`;
  const silentPath = `${dir}/.silent.webm`;
  let hasAudio = false;
  if (video) {
    await video.saveAs(silentPath);
    if (audioProc) hasAudio = muxWithAudio(silentPath, audioPath, videoPath);
    if (hasAudio) { try { rmSync(silentPath); } catch {} }
  }
  const savedVideo = hasAudio || !video ? videoPath : silentPath;
  report.push({ suite: name, video: savedVideo, audio: hasAudio, visited });
}

const desktop = { width: 1280, height: 800 };
const adminRoles = [
  { suite: '04a-district-admin-d1', email: 'district-d1@e2e.local', routes: ['/admin/district', '/admin/district/sellers', '/admin/district/orders', '/admin/district/delivery-boys'] },
  { suite: '04b-district-admin-d2', email: 'district-d2@e2e.local', routes: ['/admin/district', '/admin/district/sellers', '/admin/district/orders', '/admin/district/delivery-boys'] },
  { suite: '04c-district-sub-admin-d1', email: 'district-sub-d1@e2e.local', routes: ['/admin/district', '/admin/district/sellers', '/admin/district/orders', '/admin/district/products'] },
  { suite: '04d-zonal-admin-d1', email: 'zonal-d1@e2e.local', routes: ['/admin/district', '/admin/district/orders', '/admin/district/delivery-boys', '/admin/district/delivery/manual-allocation'] },
  { suite: '04e-jilla-admin-d1', email: 'jilla-d1@e2e.local', routes: ['/admin/district', '/admin/district/orders', '/admin/district/delivery-boys'] },
];
const rolePw = process.env.ROLE_PW;
try {
  for (const r of adminRoles) {
    if (process.env.ONLY_SUITE && !r.suite.includes(process.env.ONLY_SUITE)) continue;
    if (rolePw) {
      await recordSuite(r.suite, desktop, r.email, rolePw, r.routes);
    } else {
      report.push({ suite: r.suite, skipped: 'ROLE_PW not set' });
    }
  }
  if (process.env.E2E_SA_EMAIL && process.env.E2E_SA_PW) {
    await recordSuite(
      '03-super-admin-overview',
      { width: 1280, height: 800 },
      process.env.E2E_SA_EMAIL,
      process.env.E2E_SA_PW,
      ['/admin/super', '/admin/super/sellers', '/admin/super/orders', '/admin/super/delivery-boys', '/admin/super/analytics'],
    );
  }
  if (process.env.E2E_SELLER_EMAIL && process.env.E2E_SELLER_PASSWORD) {
    await recordSuite(
      '02a-seller-mart-web-mobile-alert-health',
      { width: 390, height: 844 },
      process.env.E2E_SELLER_EMAIL,
      process.env.E2E_SELLER_PASSWORD,
      ['/seller/alert-health'],
    );
    if (process.env.E2E_SELLER_ROUTES !== 'skip') {
      await recordSuite('02b-seller-mart-web', desktop, process.env.E2E_SELLER_EMAIL, process.env.E2E_SELLER_PASSWORD, [
        '/seller', '/seller/products', '/seller/orders', '/seller/inventory', '/seller/money',
      ]);
      await recordSuite('02c-seller-food-web', desktop, process.env.E2E_SELLER_EMAIL, process.env.E2E_SELLER_PASSWORD, [
        '/seller', '/seller/menus', '/seller/orders', '/seller/restaurant-status', '/seller/rush-hour',
      ]);
      await recordSuite('02d-seller-pharma-web', desktop, process.env.E2E_SELLER_EMAIL, process.env.E2E_SELLER_PASSWORD, [
        '/seller', '/seller/prescriptions', '/seller/products', '/seller/orders', '/seller/stores',
      ]);
    }
  }
} finally {
  await browser.close().catch(() => {});
}
writeFileSync(`${outRoot}/record-report.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.map((r) => ({ suite: r.suite, video: r.video, skipped: r.skipped, routes: r.visited?.length })), null, 2));
