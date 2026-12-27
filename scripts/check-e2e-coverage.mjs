#!/usr/bin/env node
// Coverage gate: discovers real pages/routes from disk, scans test files for route/ID
// assertions and unallowlisted skips, prints exact counts and writes e2e/artifacts/coverage.json.
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const ART = path.join(ROOT, "e2e/artifacts");
fs.mkdirSync(ART, { recursive: true });

const read = (p) => fs.readFileSync(p, "utf8");
const rel = (p) => path.relative(ROOT, p);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".next", "dist", ".git", "artifacts", ".vite"].includes(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const isTestFile = (p) =>
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(path.basename(p)) || p.endsWith("_test.go");
const isGoTest = (p) => p.endsWith("_test.go");

// ── Discover pages ────────────────────────────────────────────────────────────
const portalPages = [];
const platformApp = path.join(ROOT, "client/web/platform/app");
for (const p of walk(platformApp)) {
  if (path.basename(p) !== "page.tsx") continue;
  const relDir = path.relative(platformApp, path.dirname(p));
  const route = relDir === "" ? "/" : `/${relDir.split(path.sep).join("/")}`;
  const surface = route === "/seller" || route.startsWith("/seller/")
    ? "seller"
    : route === "/admin" || route.startsWith("/admin/")
      ? "admin"
      : "portal-other";
  portalPages.push({ surface, route, file: rel(p) });
}

const landingPages = [];
const landingDir = path.join(ROOT, "client/web/landingpage/src/routes");
for (const p of walk(landingDir)) {
  if (!p.endsWith(".tsx")) continue;
  const base = path.basename(p, ".tsx");
  const route = base === "index" ? "/" : `/${base}`;
  landingPages.push({ surface: "landing", route, file: rel(p), shell: base === "__root" });
}

const mobileScreens = new Map();
for (const p of walk(path.join(ROOT, "client/mobile/src"))) {
  if (!p.endsWith(".tsx") || p.includes("__tests__") || isTestFile(p)) continue;
  const base = path.basename(p);
  if (!/(Screen|Sheet|Gate)\.tsx$/.test(base)) continue;
  if (!mobileScreens.has(base)) {
    const surface = p.includes("/delivery/") || p.includes("/features/delivery-partner/")
      ? "delivery-mobile"
      : "customer-mobile";
    mobileScreens.set(base, { surface, route: base.replace(/\.tsx$/, ""), file: rel(p) });
  }
}
const mobilePages = [...mobileScreens.values()];

const auditText = fs.existsSync(path.join(ROOT, "docs/MASTER_AUDIT.md"))
  ? read(path.join(ROOT, "docs/MASTER_AUDIT.md"))
  : "";
const auditIds = [...new Set([...auditText.matchAll(/^\|\s*`?((?:CUS|DEL|SEL|SHL|PUB|ADM|XAPP|GAP)-\d+)`?\s*\|/gm)].map((m) => m[1]))];

// ── Test corpus ───────────────────────────────────────────────────────────────
const testRoots = [
  "e2e/tests",
  "client/web/platform/src",
  "client/web/landingpage/src",
  "client/mobile/src",
  "server/gateway",
].map((d) => path.join(ROOT, d));
const testFiles = [...new Set(testRoots.flatMap((d) => walk(d).filter(isTestFile)))];
const testTexts = new Map(testFiles.map((p) => [p, read(p)]));
const allTests = [...testTexts.values()].join("\n");

function pageCovered(page) {
  if (page.surface === "landing") {
    if (page.route === "/") return /from ["']\.\.\/routes\/index|routes\/index|landing.*home|path:\s*["']\/["']/.test(allTests);
    const token = page.route.slice(1);
    return new RegExp(`["'\`/]${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`/?]`).test(allTests);
  }
  if (page.surface === "customer-mobile" || page.surface === "delivery-mobile") {
    const name = page.route;
    return new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(allTests);
  }
  if (page.route === "/") return false;
  // exact route string, optionally followed by / or quote
  const re = new RegExp(`["'\`]${page.route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[/?"'\`])`);
  return re.test(allTests);
}

for (const p of [...portalPages, ...landingPages, ...mobilePages]) p.covered = pageCovered(p);
const auditCovered = auditIds.filter((id) => allTests.includes(`@${id}`));

// ── Skip audit + allowlist ────────────────────────────────────────────────────
const allowlistPath = path.join(ROOT, "e2e/coverage-allowlist.json");
const allowlist = fs.existsSync(allowlistPath) ? JSON.parse(read(allowlistPath)) : { entries: [] };
const skipPatterns = [
  /\b(?:test|it|describe)\.(?:skip|fixme|todo)\s*\(/,
  /\b(?:xit|xdescribe)\s*\(/,
  /\bt\.Skip(?:f)?\s*\(/,
];
const skips = [];
for (const [file, text] of testTexts) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!skipPatterns.some((re) => re.test(lines[i]))) continue;
    const context = lines.slice(Math.max(0, i - 2), i + 1).join("\n");
    const relative = rel(file);
    const inline = /ALLOWLIST:\s*(HW_ONLY|GATED_OFF|EXTERNAL_PROVIDER)/.exec(context);
    const entry = (allowlist.entries || []).find(
      (e) => relative.endsWith(e.file) && (e.includes ? lines[i].includes(e.includes) : true),
    );
    const category = inline?.[1] || entry?.category || null;
    skips.push({ file: relative, line: i + 1, text: lines[i].trim(), category, allowed: Boolean(category) });
  }
}
const unallowlistedSkips = skips.filter((s) => !s.allowed);
const hwOnly = skips.filter((s) => s.category === "HW_ONLY").length;
const missingFeature = (auditText.match(/\bMISSING_FEATURE\b/g) || []).length;

// ── Summary ───────────────────────────────────────────────────────────────────
const allPages = [...portalPages, ...landingPages, ...mobilePages];
const covered = allPages.filter((p) => p.covered).length;
const uncovered = allPages.length - covered;
const surfaces = {};
for (const p of allPages) {
  surfaces[p.surface] ??= { total: 0, covered: 0 };
  surfaces[p.surface].total++;
  if (p.covered) surfaces[p.surface].covered++;
}
const summary = {
  generatedAt: new Date().toISOString(),
  TOTAL_PAGES: allPages.length,
  COVERED: covered,
  UNCOVERED: uncovered,
  SKIPPED_UNALLOWLISTED: unallowlistedSkips.length,
  API_ONLY: 0,
  MISSING_FEATURE: missingFeature,
  HW_ONLY: hwOnly,
  AUDIT_IDS: auditIds.length,
  AUDIT_IDS_COVERED: auditCovered.length,
  TEST_FILES: testFiles.length,
  surfaces,
  uncoveredPages: allPages.filter((p) => !p.covered),
  skips,
  unallowlistedSkips,
  auditIds,
  auditCovered,
};
fs.writeFileSync(path.join(ART, "coverage.json"), JSON.stringify(summary, null, 2));

console.log("Surface | Total Pages | Covered | Uncovered | Unallowlisted Skips");
for (const [name, s] of Object.entries(surfaces)) {
  console.log(`${name} | ${s.total} | ${s.covered} | ${s.total - s.covered} | ${unallowlistedSkips.filter((x) => x.file.startsWith(name === "landing" ? "e2e/" : name.includes("mobile") ? "client/mobile/" : "e2e/")).length}`);
}
console.log(`TOTAL_PAGES=${summary.TOTAL_PAGES}`);
console.log(`COVERED=${summary.COVERED}`);
console.log(`UNCOVERED=${summary.UNCOVERED}`);
console.log(`SKIPPED_UNALLOWLISTED=${summary.SKIPPED_UNALLOWLISTED}`);
console.log(`API_ONLY=${summary.API_ONLY}`);
console.log(`MISSING_FEATURE=${summary.MISSING_FEATURE}`);
console.log(`HW_ONLY=${summary.HW_ONLY}`);
console.log(`AUDIT_IDS=${summary.AUDIT_IDS}`);
console.log(`AUDIT_IDS_COVERED=${summary.AUDIT_IDS_COVERED}`);
console.log(`TEST_FILES=${summary.TEST_FILES}`);
if (unallowlistedSkips.length) {
  console.log("UNALLOWLISTED_SKIPS:");
  for (const s of unallowlistedSkips) console.log(`  ${s.file}:${s.line} ${s.text}`);
}
console.log(`WROTE ${rel(path.join(ART, "coverage.json"))}`);
const strictCoverage = process.argv.includes("--strict-coverage");
process.exitCode = unallowlistedSkips.length > 0 || (strictCoverage && uncovered > 0) ? 1 : 0;
