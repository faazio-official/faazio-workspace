#!/usr/bin/env node
// Deterministic cross-layer binding scanner for Faazio delivery surfaces.
//
// Scans mobile/web clients (TypeScript compiler AST), Go routes/authz/tests
// (scripts/scan-go-routes.go, go/parser AST), migrations, seeds and e2e tests, then
// writes docs/ledgers/bindings-inventory.json with stable key/element ordering.
//
// Usage:
//   node scripts/scan-bindings.mjs [--strict] [--out <path>] [--quiet]
//
// --strict exits non-zero on broken route bindings, non-existent SQL table references
// in tests, swallowed/silent errors, stale locked-rule copy, and active-batch
// SEEDED_NO_ADMIN / STALE_COPY UI bucket violations.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const STRICT = argv.includes('--strict');
const QUIET = argv.includes('--quiet');
const OUT_ARG = argv.indexOf('--out');
const OUT = OUT_ARG >= 0 && argv[OUT_ARG + 1]
  ? path.resolve(ROOT, argv[OUT_ARG + 1])
  : path.join(ROOT, 'docs/ledgers/bindings-inventory.json');
const LEDGER_PATH = path.join(ROOT, 'docs/ledgers/delivery-binding-ledger.json');

const MOBILE_ROOTS = [
  'client/mobile/src/delivery',
  'client/mobile/src/features/delivery-partner',
  'client/mobile/data/delivery',
];
const MOBILE_EXTRA = ['client/mobile/src/services/api/GatewayClient.ts'];
const WEB_ADMIN_ROOTS = ['client/web/platform/app/admin/super', 'client/web/platform/app/admin/district'];
const WEB_EXTRA = ['client/web/platform/src/lib/api/delivery.ts', 'client/web/platform/src/lib/api/zones.ts'];
const GATEWAY_ROUTE_DIRS = ['server/gateway/internal/delivery', 'server/gateway/internal/geo'];
const GATEWAY_TEST_DIRS = ['server/gateway/internal/delivery'];
const MIGRATIONS_DIR = 'server/supabase/migrations';
const SEED_DIRS = ['server/supabase/seed', 'e2e/seed'];
const E2E_DIR = 'e2e';
const CLIENT_PATH_RE = /^\/(?:delivery(?:-calls)?(?:\/|$)|admin\/(?:delivery|zones|districts)(?:\/|$)|orders\/)/;

function repo(rel) { return path.join(ROOT, rel); }
function readText(rel) { return fs.readFileSync(repo(rel), 'utf8'); }
function exists(rel) { return fs.existsSync(repo(rel)); }
function relPath(abs) { return path.relative(ROOT, abs).split(path.sep).join('/'); }
function lineOf(text, idx) {
  let n = 1;
  for (let i = 0; i < idx && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function walk(relDir, pred, acc = []) {
  const abs = repo(relDir);
  if (!fs.existsSync(abs)) return acc;
  const st = fs.statSync(abs);
  if (st.isFile()) {
    const r = relPath(abs);
    if (pred(r)) acc.push(r);
    return acc;
  }
  for (const name of fs.readdirSync(abs).sort()) {
    if (name === 'node_modules' || name === '.git' || name === '.vite' || name === 'dist' || name === 'build') continue;
    walk(path.join(relDir, name), pred, acc);
  }
  return acc;
}

function findTypeScript() {
  const candidates = [
    'client/mobile/node_modules/typescript/lib/typescript.js',
    'node_modules/typescript/lib/typescript.js',
    'client/web/platform/node_modules/typescript/lib/typescript.js',
    'e2e/node_modules/typescript/lib/typescript.js',
  ];
  for (const c of candidates) if (exists(c)) return repo(c);
  throw new Error('TypeScript compiler API not found in node_modules (expected client/mobile/node_modules/typescript)');
}
const require = createRequire(import.meta.url);
const ts = require(findTypeScript());

function stableSort(value) {
  if (Array.isArray(value)) return value.map(stableSort).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = stableSort(value[k]);
    return out;
  }
  return value;
}

function sortIssues(list) {
  return list.sort((a, b) =>
    String(a.code).localeCompare(String(b.code)) ||
    String(a.file || '').localeCompare(String(b.file || '')) ||
    Number(a.line || 0) - Number(b.line || 0) ||
    String(a.detail || '').localeCompare(String(b.detail || ''))
  );
}

// ---------------------------------------------------------------------------
// 1. Go AST scan (routes, authz, dbcheck probes, test findings, polyline calls)
// ---------------------------------------------------------------------------
function runGoScanner() {
  const goArgs = [
    'run', repo('scripts/scan-go-routes.go'), '--root', ROOT,
    '--authz', 'server/gateway/internal/platform/authz/authz.go',
    '--dbcheck', 'server/gateway/cmd/dbcheck/main.go',
  ];
  for (const d of GATEWAY_ROUTE_DIRS) goArgs.push('--route', d);
  for (const d of GATEWAY_TEST_DIRS) goArgs.push('--test', d);
  try {
    const stdout = execFileSync('go', goArgs, {
      cwd: ROOT,
      env: { ...process.env, GO111MODULE: 'off' },
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(stdout);
  } catch (err) {
    console.error('scan-bindings: Go AST helper failed:', (err.stderr && err.stderr.toString()) || err.message);
    process.exit(2);
  }
}

const goData = runGoScanner();

// ---------------------------------------------------------------------------
// 2. TypeScript AST analysis (client calls, strings, catches, skips, SQL refs)
// ---------------------------------------------------------------------------
function scriptKind(rel) {
  if (rel.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (rel.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (rel.endsWith('.js') || rel.endsWith('.mjs')) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function exprText(node) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { text: node.text, template: false };
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text;
    for (const span of node.templateSpans) out += '{param}' + span.literal.text;
    return { text: out, template: true };
  }
  if (ts.isParenthesizedExpression(node)) return exprText(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const l = exprText(node.left);
    const r = exprText(node.right);
    if (l && r) return { text: l.text + r.text, template: true };
    if (l) return { text: l.text + '{param}', template: true };
    return null;
  }
  return null;
}

function objectProperty(objLit, name) {
  for (const p of objLit.properties) {
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) {
      return p.initializer;
    }
  }
  return null;
}

function isModuleSpecifier(node) {
  const p = node.parent;
  if (!p) return false;
  if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isImportEqualsDeclaration(p) || ts.isModuleDeclaration(p)) return true;
  if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && p.expression.text === 'require' && p.arguments[0] === node) return true;
  if (ts.isExternalModuleReference(p)) return true;
  return false;
}

const METHOD_NAMES = { get: 'GET', post: 'POST', put: 'PUT', patch: 'PATCH', delete: 'DELETE', del: 'DELETE', head: 'HEAD', options: 'OPTIONS' };
const HTTP_CARRIERS = new Set(['http', 'request', 'fetch', 'call', 'send', 'api', 'remote']);

function analyzeTsFile(rel) {
  const text = readText(rel);
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, scriptKind(rel));
  const result = { file: rel, text, strings: [], calls: [], catches: [], skips: [] };

  const lineOfNode = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      let method = null;
      let isHttp = false;
      if (ts.isIdentifier(callee) && callee.text === 'fetch') {
        isHttp = true;
      } else if (ts.isPropertyAccessExpression(callee)) {
        const name = callee.name.text;
        const lower = name.toLowerCase();
        if (METHOD_NAMES[lower]) {
          isHttp = true;
          method = METHOD_NAMES[lower];
        } else if (HTTP_CARRIERS.has(lower)) {
          isHttp = true;
        }
        if (lower === 'skip' || lower === 'fixme') {
          const recv = callee.expression.getText(sf);
          if (/(^|\.)(test|it|describe)$/.test(recv) || recv === 'test' || recv === 'it') {
            result.skips.push({
              line: lineOfNode(node), kind: 'ts_test_skip',
              detail: `${recv}.${name}()`,
            });
          }
        }
        if (lower === 'catch') {
          const arg0 = node.arguments[0];
          if (arg0 && (ts.isArrowFunction(arg0) || ts.isFunctionExpression(arg0))) {
            if (ts.isBlock(arg0.body) && arg0.body.statements.length === 0) {
              result.catches.push({ line: lineOfNode(node), kind: 'empty_catch', detail: '.catch(() => {})' });
            }
          }
        }
      }
      if (isHttp && node.arguments.length > 0) {
        const pt = exprText(node.arguments[0]);
        if (pt && CLIENT_PATH_RE.test(pt.text)) {
          let m = method;
          if (!m && node.arguments[1] && ts.isObjectLiteralExpression(node.arguments[1])) {
            const mp = objectProperty(node.arguments[1], 'method');
            if (mp) {
              const mt = exprText(mp);
              if (mt) m = mt.text.toUpperCase();
            }
          }
          if (!m) m = 'GET';
          result.calls.push({ line: lineOfNode(node), method: m, rawPath: pt.text });
        }
      }
    }
    if (ts.isCatchClause(node)) {
      if (!node.block.statements || node.block.statements.length === 0) {
        result.catches.push({ line: lineOfNode(node), kind: 'empty_catch', detail: 'catch {}' });
      }
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!isModuleSpecifier(node)) {
        const value = node.text;
        if (value && value.length >= 2) result.strings.push({ line: lineOfNode(node), text: value });
      }
    } else if (ts.isJsxText(node)) {
      const t = node.getText(sf).trim();
      if (t) result.strings.push({ line: lineOfNode(node), text: t });
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return result;
}

function isTestFile(rel) {
  return /(?:^|\/)(?:__tests__|__mocks__)\//.test(rel) || /\.(?:test|spec)\.[jt]sx?$/.test(rel);
}

function normalizeClientPath(p) {
  let s = p.trim();
  const q = s.indexOf('?');
  if (q >= 0) s = s.slice(0, q);
  // Query builders often interpolate directly after the path (`/foo${qs ? `?${qs}` : ""}`).
  s = s.replace(/(?<=[A-Za-z0-9_])(?:\{param\})+$/, '');
  s = s.replace(/\/+$/, '');
  return s || '/';
}

function splitPath(p) { return p.split('/'); }

function segmentsMatch(routeSeg, reqSeg) {
  if (routeSeg === reqSeg) return true;
  if (/^\{[^}]+\}$/.test(routeSeg) || /^\{[^}]+\}$/.test(reqSeg)) return true;
  return false;
}

function routeMatches(method, route, reqMethod, reqPath) {
  if (method !== reqMethod) return false;
  const a = splitPath(route);
  const b = splitPath(reqPath);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!segmentsMatch(a[i], b[i])) return false;
  }
  return true;
}

function findRoute(reqMethod, reqPath) {
  return goData.routes.find((r) => routeMatches(r.method, r.path, reqMethod, reqPath));
}

function findAuthz(reqMethod, reqPath) {
  for (const [key, entry] of Object.entries(goData.authz)) {
    const idx = key.indexOf(' ');
    if (idx < 0) continue;
    const method = key.slice(0, idx);
    const routePath = key.slice(idx + 1);
    if (routeMatches(method, routePath, reqMethod, reqPath)) return { key, ...entry };
  }
  return null;
}

// Collect client files
const mobileFiles = [];
for (const d of MOBILE_ROOTS) walk(d, (p) => /\.(ts|tsx|js|jsx)$/.test(p), mobileFiles);
for (const f of MOBILE_EXTRA) if (exists(f)) mobileFiles.push(f);

const webAdminFiles = [];
for (const d of WEB_ADMIN_ROOTS) {
  const all = walk(d, (p) => /\.(ts|tsx)$/.test(p));
  for (const f of all) {
    const lower = f.toLowerCase();
    if (lower.includes('/delivery') || lower.includes('/zones')) webAdminFiles.push(f);
  }
}
for (const f of WEB_EXTRA) if (exists(f)) webAdminFiles.push(f);

const e2eFiles = walk(E2E_DIR, (p) => /\.(ts|tsx|js|mjs)$/.test(p));

const analyzed = new Map();
for (const f of [...new Set([...mobileFiles, ...webAdminFiles, ...e2eFiles])]) {
  analyzed.set(f, analyzeTsFile(f));
}

// ---------------------------------------------------------------------------
// 3. Route & client parity + RBAC capability parity
// ---------------------------------------------------------------------------
const capabilitiesPath = 'server/gateway/internal/platform/auth/capabilities.json';
const capabilitiesDoc = JSON.parse(readText(capabilitiesPath));
const capabilityKeys = new Set((capabilitiesDoc.capabilities || []).map((c) => c.key));
const roleBaselines = capabilitiesDoc.roles || {};

const routeParityIssues = [];
const clientCalls = [];
for (const f of [...new Set([...mobileFiles, ...webAdminFiles])].sort()) {
  if (isTestFile(f)) continue;
  const a = analyzed.get(f);
  for (const c of a.calls) {
    const norm = normalizeClientPath(c.rawPath);
    // Query-string templates already stripped; ignore non-delivery orders calls.
    if (norm.startsWith('/orders/') && !norm.includes('delivery')) continue;
    clientCalls.push({ file: f, line: c.line, method: c.method, path: norm, rawPath: c.rawPath });
    const hit = findRoute(c.method, norm);
    if (!hit) {
      routeParityIssues.push({
        code: 'dead_ui_call', severity: 'error', file: f, line: c.line,
        detail: `${c.method} ${norm} has no matching Go route`,
      });
    }
  }
}
clientCalls.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.path.localeCompare(b.path));

// Go routes vs authz map (admin surface requires a mapped capability).
for (const r of goData.routes) {
  if (r.path.startsWith('/admin/')) {
    const hit = findAuthz(r.method, r.path);
    if (!hit) {
      routeParityIssues.push({
        code: 'orphan_admin_route', severity: 'error', file: r.file, line: r.line,
        detail: `${r.route} is registered but missing from authz.go`,
      });
    }
  }
}

// Authz capability names must exist in capabilities.json.
for (const [key, entry] of Object.entries(goData.authz)) {
  for (const cap of entry.capabilities || []) {
    if (!capabilityKeys.has(cap)) {
      routeParityIssues.push({
        code: 'capability_mismatch', severity: 'error', file: 'server/gateway/internal/platform/authz/authz.go',
        line: 0, detail: `${key} references unknown capability "${cap}"`,
      });
    }
  }
  if (key.includes('/admin/delivery') || key.includes('/admin/zones') || key.includes('/admin/delivery-boys')) {
    const idx = key.indexOf(' ');
    const method = key.slice(0, idx);
    const routePath = key.slice(idx + 1);
    const hit = goData.routes.find((r) => routeMatches(r.method, r.path, method, routePath));
    if (!hit) {
      routeParityIssues.push({
        code: 'dead_authz_route', severity: 'error', file: 'server/gateway/internal/platform/authz/authz.go',
        line: 0, detail: `${key} has no registered Go route in delivery/geo`,
      });
    }
  }
}
// Delivery rider routes must not require an admin page-only capability mismatch: admin routes with
// rider-facing path prefixes are intentionally skipped from orphan checks.
sortIssues(routeParityIssues);

// ---------------------------------------------------------------------------
// 4. DB schema <-> seed parity
// ---------------------------------------------------------------------------
const migrationFiles = walk(MIGRATIONS_DIR, (p) => p.endsWith('.sql'));
const tableSet = new Set();
const schemaSet = new Set();
for (const f of migrationFiles) {
  const text = readText(f);
  for (const re of [
    /create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)/gi,
    /create\s+(?:or\s+replace\s+)?(?:materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)/gi,
  ]) {
    let m;
    while ((m = re.exec(text))) {
      const name = m[1].toLowerCase();
      tableSet.add(name);
      schemaSet.add(name.split('.')[0]);
    }
  }
  let m;
  const schemaRe = /create\s+schema\s+(?:if\s+not\s+exists\s+)?([a-z_][a-z0-9_]*)/gi;
  while ((m = schemaRe.exec(text))) schemaSet.add(m[1].toLowerCase());
}

const seedFiles = [];
for (const d of SEED_DIRS) walk(d, (p) => /\.(sql|sh)$/.test(p), seedFiles);

const schemaSeedIssues = [];

// 4a. Probed NOT NULL columns (variant_group_id 0196) must be present in every catalog.products seed INSERT.
const probedNonNull = [];
for (const p of goData.probes) {
  const m = p.sql.match(/from\s+([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)\s+where\s+([a-z_][a-z0-9_]*)\s+is\s+null/i);
  if (/\(\s*count\(\s*\*\s*\)\s*=\s*0\s*\)/i.test(p.sql) && m) {
    probedNonNull.push({ probe: p.name, table: m[1].toLowerCase(), column: m[2].toLowerCase() });
  }
}
const probeByTable = new Map();
for (const p of probedNonNull) {
  if (!probeByTable.has(p.table)) probeByTable.set(p.table, []);
  probeByTable.get(p.table).push(p);
}

for (const f of seedFiles) {
  const text = readText(f);
  const insertRe = /insert\s+into\s+([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)\s*\(([^)]*)\)/gi;
  let m;
  while ((m = insertRe.exec(text))) {
    const table = m[1].toLowerCase();
    const cols = m[2].split(',').map((c) => c.trim().replace(/^["']|["']$/g, '').toLowerCase());
    for (const p of probeByTable.get(table) || []) {
      if (!cols.includes(p.column)) {
        schemaSeedIssues.push({
          code: 'missing_probed_column', severity: 'error', file: f,
          line: lineOf(text, m.index), detail: `INSERT into ${table} omits ${p.column} (dbcheck probe "${p.probe}")`,
        });
      }
    }
  }
}

// 4b. Seed inserts into delivery.zones must not be paused/empty; tests needing a LIVE hub zone must be seeded.
const e2eSeedText = seedFiles.filter((f) => f.startsWith('e2e/seed/')).map((f) => readText(f)).join('\n');
for (const f of seedFiles) {
  const text = readText(f);
  const zoneRe = /(insert\s+into\s+delivery\.zones|update\s+delivery\.zones)[\s\S]{0,1200}?;/gi;
  let m;
  while ((m = zoneRe.exec(text))) {
    const stmt = m[0];
    const line = lineOf(text, m.index);
    if (/'(PAUSED|ARCHIVED|DRAFT)'/i.test(stmt)) {
      schemaSeedIssues.push({
        code: 'paused_or_empty_zone_seed', severity: 'error', file: f, line,
        detail: 'delivery.zones seed row uses a non-LIVE status',
      });
    }
    if (/h3_cells[\s\S]{0,80}?'\{\}'/i.test(stmt) || /'\{\}'::text\[\]/.test(stmt)) {
      schemaSeedIssues.push({
        code: 'paused_or_empty_zone_seed', severity: 'error', file: f, line,
        detail: 'delivery.zones seed row has empty h3_cells',
      });
    }
  }
}

const deliveryTestFiles = walk('server/gateway/internal/delivery', (p) => p.endsWith('_test.go'));
const neededZones = new Map();
for (const f of deliveryTestFiles) {
  const text = readText(f);
  const re = /"districtCode"\s*:\s*"([A-Z0-9-]+)"[\s\S]{0,160}?"hubZone"\s*:\s*"([A-Z0-9-]+)"/g;
  let m;
  while ((m = re.exec(text))) {
    neededZones.set(m[2], { districtCode: m[1], hubZone: m[2], file: f, line: lineOf(text, m.index) });
  }
}
for (const z of [...neededZones.values()].sort((a, b) => a.hubZone.localeCompare(b.hubZone))) {
  const hasSeed = new RegExp(
    `(?:zone_code[^']*'${z.hubZone}'|'${z.hubZone}'[\\s\\S]{0,400}'LIVE')`, 'i'
  ).test(e2eSeedText) &&
    new RegExp(`insert\\s+into\\s+delivery\\.zones[\\s\\S]{0,1200}'${z.hubZone}'`, 'i').test(e2eSeedText) &&
    new RegExp(`insert\\s+into\\s+delivery\\.zones[\\s\\S]{0,1200}'${z.hubZone}'[\\s\\S]{0,600}'LIVE'`, 'i').test(e2eSeedText);
  if (!hasSeed) {
    schemaSeedIssues.push({
      code: 'missing_live_zone_seed', severity: 'error', file: z.file, line: z.line,
      detail: `e2e/seed has no LIVE delivery.zones row with non-empty H3 cells for hubZone=${z.hubZone} (district ${z.districtCode})`,
    });
  }
}

// 4c. District role capability grants in e2e seed must cover allowed-path test calls.
const e2eSeedFiles = seedFiles.filter((f) => f.startsWith('e2e/seed/'));
const portalSeedRowsByRole = new Map(); // role -> [{file, line, text}]
for (const f of e2eSeedFiles) {
  const text = readText(f);
  const blockRe = /insert\s+into\s+admins\.portal_users[\s\S]*?;/gi;
  let m;
  while ((m = blockRe.exec(text))) {
    const stmt = m[0];
    const baseLine = lineOf(text, m.index);
    stmt.split('\n').forEach((line, idx) => {
      const roleMatch = line.match(/'(DISTRICT_ADMIN|DISTRICT_SUB_ADMIN|ZONAL_ADMIN|JILLA_ADMIN|SELLER|SUPPORT|SUPER_ADMIN)'/);
      if (roleMatch) {
        if (!portalSeedRowsByRole.has(roleMatch[1])) portalSeedRowsByRole.set(roleMatch[1], []);
        portalSeedRowsByRole.get(roleMatch[1]).push({ file: f, line: baseLine + idx, text: line });
      }
    });
  }
}
const seenGrantChecks = new Set();
for (const call of goData.testCalls) {
  if (call.denied || !call.role || call.role === 'SUPER_ADMIN') continue;
  if (!call.path.startsWith('/admin/')) continue;
  if (!(call.role in roleBaselines)) continue;
  const authz = findAuthz(call.method, call.path);
  if (!authz) continue;
  const baseline = new Set(roleBaselines[call.role] || []);
  const caps = authz.capabilities || [];
  if (caps.some((c) => baseline.has(c))) continue;
  const rows = portalSeedRowsByRole.get(call.role);
  if (!rows || rows.length === 0) continue;
  const granted = rows.some((row) => caps.some((c) => new RegExp(`['"]${c.replace('.', '\\.')}['"]`).test(row.text)));
  if (granted) continue;
  for (const row of rows) {
    const key = `${row.file}:${row.line}:${call.role}:${caps.join(',')}`;
    if (seenGrantChecks.has(key)) continue;
    seenGrantChecks.add(key);
    schemaSeedIssues.push({
      code: 'missing_capability_grant', severity: 'error', file: row.file, line: row.line,
      detail: `${call.role} seed row lacks one of [${caps.join(', ')}] required by ${call.file}:${call.line} (${call.method} ${call.path})`,
    });
  }
}
sortIssues(schemaSeedIssues);

// ---------------------------------------------------------------------------
// 5. Silent-skip & swallowed-error detector + nonexistent SQL table refs
// ---------------------------------------------------------------------------
const silentIssues = [];
for (const s of goData.skips) {
  silentIssues.push({ code: 'go_t_skip', severity: 'error', file: s.file, line: s.line, detail: s.detail });
}
for (const s of goData.swallows) {
  const code = s.kind === 'ignored_sql_err' ? 'ignored_sql_err' : 'swallowed_sql_err';
  silentIssues.push({ code, severity: 'error', file: s.file, line: s.line, detail: s.detail });
}
// Swallowed errors / silent skips are a FAIL gate for e2e/** and server/gateway/internal/delivery/**.
for (const f of e2eFiles) {
  const a = analyzed.get(f);
  for (const s of a.skips) silentIssues.push({ code: 'ts_test_skip', severity: 'error', file: f, line: s.line, detail: s.detail });
  for (const c of a.catches) silentIssues.push({ code: 'empty_catch', severity: 'error', file: f, line: c.line, detail: c.detail });
}

// SQL table refs from Go tests (AST helper) and TS e2e/seed strings.
const tableRefChecks = [];
for (const r of goData.sqlRefs) tableRefChecks.push({ file: r.file, line: r.line, op: r.op, table: r.table });
const SQL_REF_RE = /\b(from|into|update|join)\s+([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)/gi;
const IGNORED_SCHEMAS = new Set(['pg_catalog', 'information_schema', 'pg_toast', 'extensions']);
for (const f of [...e2eFiles, ...seedFiles.filter((x) => x.endsWith('.sql'))]) {
  const text = readText(f);
  let m;
  while ((m = SQL_REF_RE.exec(text))) {
    const table = m[2].toLowerCase();
    if (IGNORED_SCHEMAS.has(table.split('.')[0])) continue;
    tableRefChecks.push({ file: f, line: lineOf(text, m.index), op: m[1].toLowerCase(), table });
  }
}
const seenRefIssues = new Set();
for (const r of tableRefChecks) {
  const schema = r.table.split('.')[0];
  if (IGNORED_SCHEMAS.has(schema)) continue;
  if (!tableSet.has(r.table)) {
    const key = `${r.file}:${r.line}:${r.table}`;
    if (seenRefIssues.has(key)) continue;
    seenRefIssues.add(key);
    silentIssues.push({
      code: 'nonexistent_table_ref', severity: 'error', file: r.file, line: r.line,
      detail: `${r.op} ${r.table} — table is not defined in ${MIGRATIONS_DIR}`,
    });
  }
}
sortIssues(silentIssues);

// ---------------------------------------------------------------------------
// 6. Locked-rule & stale-copy guard
// ---------------------------------------------------------------------------
const lockedIssues = [];
const STALE_QR_RE = /regenerate the QR/i;
const QR_GATE_RE = /\bqr_scan_required\b/g;
const scanStringHits = new Set();

function addLockedOnce(set, issue) {
  const key = `${issue.code}:${issue.file}:${issue.line}:${issue.detail}`;
  if (set.has(key)) return;
  set.add(key);
  lockedIssues.push(issue);
}

// Stale copy is flagged in active client surfaces (not e2e specs, which legitimately assert absence).
for (const f of [...new Set([...mobileFiles, ...webAdminFiles])]) {
  const a = analyzed.get(f);
  for (const s of a.strings) {
    if (STALE_QR_RE.test(s.text)) {
      addLockedOnce(scanStringHits, {
        code: 'stale_qr_copy', severity: 'error', file: f, line: s.line,
        detail: 'stale pickup-QR copy: ask the store to regenerate the QR',
      });
    }
    if (/go[ -]?online.*\bQR\b|\bQR\b.*go[ -]?online/i.test(s.text)) {
      addLockedOnce(scanStringHits, {
        code: 'stale_go_online_qr_copy', severity: 'error', file: f, line: s.line,
        detail: 'go-online zone QR gate copy violates the locked no-zone-QR-gate rule',
      });
    }
  }
  // qr_scan_required references in any client/e2e text (comments included).
  for (const m of a.text.matchAll(/\bqr_scan_required\b/g)) {
    addLockedOnce(scanStringHits, {
      code: 'qr_scan_required_ref', severity: 'error', file: f, line: lineOf(a.text, m.index),
      detail: 'qr_scan_required references deprecated go-online zone QR gate (locked rule: no gate)',
    });
  }
}
// qr_scan_required across gateway + migrations (audit 0269 vs locked rule).
for (const f of [
  ...migrationFiles,
  ...walk('server/gateway/internal/delivery', (p) => p.endsWith('.go')),
  'server/gateway/cmd/dbcheck/main.go',
]) {
  if (!exists(f)) continue;
  const text = readText(f);
  for (const m of text.matchAll(QR_GATE_RE)) {
    addLockedOnce(scanStringHits, {
      code: 'qr_scan_required_ref', severity: 'error', file: f, line: lineOf(text, m.index),
      detail: 'qr_scan_required references deprecated go-online zone QR gate (locked rule: no gate)',
    });
  }
}
// Straight stop-to-stop polyline (EncodePolyline(order.Stops)).
for (const p of goData.polylineCalls || []) {
  if (/Stops/i.test(p.arg)) {
    lockedIssues.push({
      code: 'straight_polyline', severity: 'error', file: p.file, line: p.line,
      detail: `EncodePolyline(${p.arg}) encodes straight stop-to-stop geometry, not road-snapped polyline`,
    });
  }
}
sortIssues(lockedIssues);

// ---------------------------------------------------------------------------
// 7. UI / config bucket classification (delivery surfaces only)
// ---------------------------------------------------------------------------
const ledger = exists('docs/ledgers/delivery-binding-ledger.json')
  ? JSON.parse(readText('docs/ledgers/delivery-binding-ledger.json'))
  : null;
const activeBatches = ledger && Array.isArray(ledger.items)
  ? [...new Set(ledger.items
      .filter((i) => ['FAILING', 'BLOCKED', 'NEEDS_EVAL'].includes(i.status))
      .map((i) => i.batch))].sort()
  : ['B1_FACE_ONBOARDING', 'B2_VALHALLA_H3_ZONES', 'B3_ENTERPRISE_SAFETY'];

const STATIC_LABEL_RE = /^(save|cancel|ok|okay|back|close|submit|retry|next|previous|done|yes|no|search|filter|loading|confirm|delete|edit|add|create|update|reset|apply|view|copy|remove|dismiss|open|refresh|clear|select|share|call|message|logout|sign in|sign out|continue|skip|got it|allow|deny|enable|disable|on|off|all|none|error|warning|success|info|help|details|status|actions)$/i;
const MACHINE_TOKEN_RE = /^(?:[A-Z0-9_+./-]+|[a-z0-9_./-]+|#[0-9a-f]{3,8}|rgba?\([^)]*\))$/;
const POLICY_RE = /₹|\b(penalty|surcharge|overstay|wait[ _-]?time|per[ _-]?km|per[ _-]?min|commission|payout|surge|incentive|minimum fare|maximum|free delivery)\b/i;
const STALE_COPY_RE = /regenerate the QR|go[ -]?online.*\bQR\b|\bQR\b.*go[ -]?online/i;
const UI_PATH_RE = /^(?:\/|\.\/|\.\.\/|https?:\/\/|[a-z0-9_.-]+\.(?:png|jpg|jpeg|svg|webp|ts|tsx|js|json)$)/i;

function inferBatch(file, text) {
  const hay = `${file} ${text}`.toLowerCase();
  if (/(sos|insurance|blackmark|drop[ _-]?photo|wait[ _-]?time|foreground|boot|proof)/.test(hay)) return 'B3_ENTERPRISE_SAFETY';
  if (/(zone|h3|polyline|valhalla|surge|hotspot|boundary|taluk|route|map)/.test(hay)) return 'B2_VALHALLA_H3_ZONES';
  if (/(face|onboard|kyc|qr|pickup|otp|slot|register|verif)/.test(hay)) return 'B1_FACE_ONBOARDING';
  if (file.includes('/zones')) return 'B2_VALHALLA_H3_ZONES';
  return 'B1_FACE_ONBOARDING';
}

const uiEntries = [];
const SERVICE_ONLY_FILES = new Set([...MOBILE_EXTRA, ...WEB_EXTRA]);
const uiFiles = [...new Set([...mobileFiles, ...webAdminFiles])]
  .filter((f) => /\.(ts|tsx)$/.test(f) && !SERVICE_ONLY_FILES.has(f) && !isTestFile(f))
  .sort();
for (const f of uiFiles) {
  const a = analyzed.get(f);
  for (const s of a.strings) {
    const text = s.text.replace(/\s+/g, ' ').trim();
    if (!text || text.length < 2) continue;
    if (UI_PATH_RE.test(text)) continue;
    if (/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(text) && text.includes('-') && !text.includes(' ')) {
      // CSS/token-like kebab identifiers are static styling constants, not copy.
    }
    let bucket;
    let reason;
    if (STALE_COPY_RE.test(text)) {
      bucket = 'STALE_COPY';
      reason = 'matches stale pickup/go-online QR copy rule';
    } else if (POLICY_RE.test(text)) {
      bucket = 'HARDCODED_POLICY';
      reason = 'policy/fee/timing constant embedded in UI surface';
    } else if (STATIC_LABEL_RE.test(text) || MACHINE_TOKEN_RE.test(text)) {
      bucket = 'STATIC_UI';
      reason = 'generic button/label or machine token — keep static, never admin-managed';
    } else if (f.startsWith('client/mobile/data/delivery/')) {
      bucket = 'SEEDED_NO_ADMIN';
      reason = 'mobile delivery seed/preview constant with no admin owner';
    } else if (f.startsWith('client/web/platform/app/admin/')) {
      bucket = 'DB_BACKED_WITH_ADMIN';
      reason = 'admin portal delivery/zones surface (DB-backed field/label)';
    } else {
      bucket = 'STATIC_UI';
      reason = 'client surface copy/constant';
    }
    uiEntries.push({
      file: f, line: s.line, text: text.slice(0, 240), bucket, reason,
      batch: inferBatch(f, text),
    });
  }
}
uiEntries.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.text.localeCompare(b.text));
const uiCounts = { STATIC_UI: 0, DB_BACKED_WITH_ADMIN: 0, SEEDED_NO_ADMIN: 0, HARDCODED_POLICY: 0, STALE_COPY: 0 };
for (const e of uiEntries) uiCounts[e.bucket] = (uiCounts[e.bucket] || 0) + 1;

const uiBucketViolations = uiEntries.filter(
  (e) => ['SEEDED_NO_ADMIN', 'STALE_COPY'].includes(e.bucket) && activeBatches.includes(e.batch)
);

// ---------------------------------------------------------------------------
// 8. Strict gate + deterministic output
// ---------------------------------------------------------------------------
const strictViolations = [];
for (const [section, issues] of [
  ['routeParity', routeParityIssues],
  ['schemaSeedParity', schemaSeedIssues],
  ['silentSkips', silentIssues],
  ['lockedRuleGuard', lockedIssues],
]) {
  for (const i of issues) if (i.severity === 'error') strictViolations.push({ section, ...i });
}
for (const e of uiBucketViolations) {
  strictViolations.push({
    section: 'uiBuckets', code: 'ui_bucket_violation', severity: 'error',
    file: e.file, line: e.line, detail: `${e.bucket} (${e.batch}): ${e.text}`,
  });
}
strictViolations.sort((a, b) =>
  String(a.section).localeCompare(String(b.section)) ||
  String(a.code).localeCompare(String(b.code)) ||
  String(a.file || '').localeCompare(String(b.file || '')) ||
  Number(a.line || 0) - Number(b.line || 0)
);

const routeKeys = Object.keys(goData.authz || {}).sort();
const inventory = {
  schemaVersion: 1,
  generator: 'scripts/scan-bindings.mjs',
  deterministic: true,
  scanned: {
    mobile: [...MOBILE_ROOTS, ...MOBILE_EXTRA],
    web: [...WEB_ADMIN_ROOTS, ...WEB_EXTRA],
    gatewayRoutes: GATEWAY_ROUTE_DIRS,
    migrations: MIGRATIONS_DIR,
    seeds: SEED_DIRS,
    e2e: E2E_DIR,
  },
  routeParity: {
    goRoutes: goData.routes.length,
    authzRoutes: routeKeys.length,
    clientCalls,
    issues: routeParityIssues,
  },
  schemaSeedParity: {
    migrationTables: tableSet.size,
    probedColumns: probedNonNull,
    issues: schemaSeedIssues,
  },
  silentSkips: {
    goTestSkips: goData.skips.length,
    swallowedErrors: goData.swallows.length,
    sqlTableRefsChecked: tableRefChecks.length,
    issues: silentIssues,
  },
  lockedRuleGuard: {
    issues: lockedIssues,
  },
  uiBuckets: {
    counts: uiCounts,
    activeBatches,
    entries: uiEntries,
    violations: uiBucketViolations,
  },
  strict: {
    activeBatches,
    violationCount: strictViolations.length,
    violations: strictViolations,
  },
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(stableSort(inventory), null, 2) + '\n');

if (!QUIET) {
  const counts = {};
  for (const v of strictViolations) counts[v.code] = (counts[v.code] || 0) + 1;
  console.log(JSON.stringify({
    out: relPath(OUT),
    goRoutes: goData.routes.length,
    authzRoutes: routeKeys.length,
    clientCalls: clientCalls.length,
    issues: {
      routeParity: routeParityIssues.length,
      schemaSeedParity: schemaSeedIssues.length,
      silentSkips: silentIssues.length,
      lockedRuleGuard: lockedIssues.length,
      uiBucketViolations: uiBucketViolations.length,
    },
    uiCounts,
    strictViolationCount: strictViolations.length,
    strictCodes: counts,
  }, null, 2));
}

if (STRICT && strictViolations.length > 0) {
  if (!QUIET) {
    console.error(`scan-bindings --strict: FAIL (${strictViolations.length} violation(s))`);
    for (const v of strictViolations.slice(0, 40)) {
      console.error(`  [${v.code}] ${v.file}:${v.line || 0} ${v.detail || ''}`);
    }
    if (strictViolations.length > 40) console.error(`  ... and ${strictViolations.length - 40} more in ${relPath(OUT)}`);
  }
  process.exit(1);
}
if (!QUIET) console.log(`scan-bindings${STRICT ? ' --strict' : ''}: OK`);
