#!/usr/bin/env node
// Zero-dependency validator for docs/flows and docs/decisions.
// Usage: node scripts/check-flows.mjs [--impact <path> ...] [--git-diff] [--help]

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FLOW_ROOT = join(ROOT, 'docs/flows');
const MAX_WARN = 180;
const MAX_FAIL = 300;

const STATUSES = new Set(['DRAFT', 'MISMATCH_FOUND', 'PARTIAL', 'VERIFIED']);
const EVIDENCE = new Set(['INFERRED', 'VERIFIED_STATIC', 'VERIFIED_RUNTIME', 'UNKNOWN']);
const TIERS = new Set(['spine', 'leaf']);
const REQUIRED_SECTIONS = [
  'Purpose & Scope',
  'Preconditions & Permissions (RBAC / Auth / Scoping)',
  'Intended Contract',
  'Canonical State Transitions & Machine Contracts',
  'Cross-Role Handoff Table',
  'Actual Code Today vs. Contract (Gaps Only)',
  'Verification & Linked Tests',
  'Open Questions & Decisions',
];

const errors = [];
const warnings = [];
const err = (m) => errors.push(m);
const warn = (m) => warnings.push(m);
const toPosix = (p) => String(p).replace(/\\/g, '/');
const rel = (p) => {
  const r = relative(ROOT, p);
  return toPosix(r).replace(/^\.\//, '');
};

// Strip a trailing YAML comment (` #...`) only when `#` is outside quotes.
function stripInlineComment(raw) {
  let quote = null;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quote) {
      if (quote === '"' && c === '\\') { i++; continue; }
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

function unquoteScalar(s) {
  const t = s.trim();
  if (t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0]) {
    return t.slice(1, -1);
  }
  return t;
}

function parseScalar(raw) {
  const v = stripInlineComment(raw).trim();
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'")) {
    const q = v[0];
    for (let i = 1; i < v.length; i++) {
      if (q === '"' && v[i] === '\\') { i++; continue; }
      if (v[i] === q) return v.slice(1, i);
    }
  }
  return unquoteScalar(v);
}

function parseInlineArray(inner) {
  const items = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      if (quote === '"' && c === '\\') { cur += c + (inner[++i] ?? ''); continue; }
      cur += c;
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === ',') {
      if (cur.trim()) items.push(cur.trim());
      cur = '';
    } else {
      cur += c;
    }
  }
  if (cur.trim()) items.push(cur.trim());
  return items.map(unquoteScalar).filter((s) => s !== '');
}

function parseFrontmatter(input) {
  const text = String(input).replace(/\r\n?/g, '\n');
  if (!text.startsWith('---\n')) return null;
  const end = text.indexOf('\n---\n', 4);
  if (end === -1) return null;
  const raw = text.slice(4, end).split('\n');
  const data = {};
  let current = null;
  for (const line of raw) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (/^\s+-\s+/.test(line) && current) {
      const item = parseScalar(line.replace(/^\s+-\s+/, ''));
      if (item !== '') data[current].push(item);
      continue;
    }
    const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!m) continue;
    const [, key, val] = m;
    const clean = stripInlineComment(val).trim();
    if (clean === '' || clean === '[]') {
      data[key] = [];
      current = key;
    } else if (clean.startsWith('[') && clean.endsWith(']')) {
      data[key] = parseInlineArray(clean.slice(1, -1));
      current = null;
    } else {
      data[key] = parseScalar(val);
      current = null;
    }
  }
  const body = text.slice(end + 5);
  return { data, body, lineCount: text.split('\n').length };
}

function walk(dir, predicate) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'changes') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, predicate));
    else if (predicate(full)) out.push(full);
  }
  return out;
}

function parseTable(text, headerStart) {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.startsWith(headerStart));
  if (i === -1) return null;
  const headers = lines[i].split('|').slice(1, -1).map((s) => s.trim());
  const rows = [];
  for (let j = i + 2; j < lines.length && lines[j].trim().startsWith('|'); j++) {
    const cells = lines[j].split('|').slice(1, -1).map((s) => s.trim());
    const row = {};
    headers.forEach((h, k) => (row[h] = cells[k] ?? ''));
    rows.push(row);
  }
  return { headers, rows };
}

function extractSections(body) {
  const sections = {};
  let cur = null;
  for (const line of body.split('\n')) {
    const m = line.match(/^##\s+(.+?)\s*$/);
    if (m) {
      cur = m[1];
      sections[cur] = '';
    } else if (cur) {
      sections[cur] += line + '\n';
    }
  }
  return sections;
}

function globToRegex(glob) {
  let g = toPosix(glob).replace(/[.+^${}()|[\]\\]/g, '\\$&');
  g = g
    .replace(/\*\*\//g, '\u0000')
    .replace(/\*\*/g, '\u0001')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '(?:.*/)?')
    .replace(/\u0001/g, '.*');
  return new RegExp(`^${g}$`);
}

// Repo-wide file index used for source_globs validation and --unmapped coverage.
const REPO_WALK_SKIP = new Set([
  '.git', 'node_modules', '.next', '.output', '.vercel', '.turbo', 'dist', 'build', 'coverage',
  'vendor', 'graphify-out', 'downloads', 'releases', 'archive', '.playwright-mcp', '.vite',
  'mart_capture', 'e2e', '.DS_Store',
]);
let _repoFiles = null;
function listRepoFiles() {
  if (_repoFiles) return _repoFiles;
  const out = [];
  const scan = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (REPO_WALK_SKIP.has(entry.name)) continue;
        scan(join(dir, entry.name));
      } else if (entry.isFile()) {
        out.push(rel(join(dir, entry.name)));
      }
    }
  };
  scan(ROOT);
  _repoFiles = out;
  return out;
}
function globMatchesRepoFile(glob) {
  const re = globToRegex(glob);
  return listRepoFiles().some((f) => re.test(f));
}

// Explicit ignore configuration for --unmapped (domain files only; never tests, generated
// code, build artifacts, migrations, vendor, or pure UI primitives/icons/styling config).
const APP_SOURCE_ROOTS = [
  'server/gateway',
  'client/mobile/src',
  'client/web/platform',
  'client/web/landingpage/src',
  'data',
  'shared',
];
const IGNORE_DIR_SEGMENTS = new Set([
  'node_modules', '.git', '.next', '.output', 'dist', 'build', 'coverage', 'vendor',
  'graphify-out', 'public', 'assets', '__tests__', '__mocks__', 'testdata', 'testenv', 'authtest',
  'tests', 'e2e', 'theme', 'ui', 'brand', 'motion', 'styles',
]);
const IGNORE_PREFIXES = [
  'server/supabase/',
  'server/gateway/cmd/',
  'server/gateway/tools/',
  'server/gateway/internal/server/',
  'server/gateway/internal/errorsink/',
  'server/gateway/internal/contracts/',
  'server/gateway/internal/platform/db/',
  'server/gateway/internal/platform/cache/',
  'server/gateway/internal/platform/config/',
  'server/gateway/internal/platform/httpx/',
  'server/gateway/internal/platform/locale/',
  'server/gateway/internal/platform/mongo/',
  'server/gateway/internal/platform/r2/',
  'server/gateway/internal/platform/edgecache/',
  'server/gateway/internal/platform/cloudflare/',
  'server/gateway/internal/platform/imgconv/',
  'server/gateway/internal/platform/testenv/',
  'server/gateway/internal/platform/authtest/',
  'server/gateway/internal/platform/razorpaypay/',
  'server/gateway/.secrets/',
  'server/gateway/migrate/',
  'server/gateway/rider-qa/',
  'server/gateway/scripts/',
  'client/web/platform/.wrangler/',
  'client/mobile/src/assets/',
  'client/mobile/src/theme/',
  'client/mobile/src/components/',
  'client/mobile/src/navigation/',
  'client/mobile/src/delivery/theme/',
  'client/web/platform/e2e/',
  'client/web/platform/scripts/',
  'client/web/platform/public/',
  'client/web/platform/src/assets/',
  'client/web/platform/src/components/ui/',
  'client/web/platform/src/lib/ui/',
  'client/web/landingpage/src/assets/',
  'client/web/landingpage/src/components/ui/',
  'client/web/landingpage/src/test/',
  'shared/generated/',
];
const IGNORE_FILE_PATTERNS = [
  /\.test\.[cm]?[jt]sx?$/,
  /\.spec\.[cm]?[jt]sx?$/,
  /_test\.go$/,
  /\.d\.ts$/,
  /\.generated\.[jt]sx?$/,
  /(^|\/)routeTree\.gen\.[jt]s$/,
  /(^|\/)\.DS_Store$/,
  /(^|\/)(next-env\.d\.ts|next\.config\.[jt]s|eslint\.config\.[jt]s|postcss\.config\.[cm]?js|tailwind\.config\.[jt]s|vitest\.config\.[jt]s|playwright\.config\.[jt]s|tsconfig[^/]*\.json|package(-lock)?\.json|wrangler\.jsonc|open-next\.config\.[jt]s|components\.json)$/,
  /\.(svg|png|jpe?g|webp|gif|ico|woff2?|ttf|mp4|webm|css|scss)$/i,
  /\.(md|mod|sum|lock|toml|ya?ml|sqlite3?|sqlite-shm|sqlite-wal|tsbuildinfo)$/i,
  /(^|\/)\.[^/]+$/,
  /(^|\/)(Dockerfile|docker-compose\.yml|vercel\.json|wrangler\.jsonc)$/,
  /(^|\/)(migrate|rider-qa)$/,
];
function isIgnoredInfra(relPosix) {
  if (IGNORE_FILE_PATTERNS.some((re) => re.test(relPosix))) return true;
  if (IGNORE_PREFIXES.some((p) => relPosix.startsWith(p))) return true;
  const parts = relPosix.split('/');
  return parts.slice(0, -1).some((seg) => IGNORE_DIR_SEGMENTS.has(seg));
}
function listAppFiles() {
  return listRepoFiles().filter(
    (f) => APP_SOURCE_ROOTS.some((root) => f === root || f.startsWith(`${root}/`) || (root === 'shared' && f.startsWith('shared/'))),
  );
}

const flowFiles = walk(FLOW_ROOT, (f) => /^docs\/flows\/[^/]+\/[^/]+\.md$/.test(rel(f)));
const parsedFlows = new Map();
const indexGlobs = new Map();
const indexFlows = new Map();
const parseGlobCell = (cell) =>
  String(cell || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && s !== '—' && s !== '-');
function flowSourceGlobs(id) {
  const spec = parsedFlows.get(id);
  return [...new Set([...(spec?.d.source_globs || []), ...(indexGlobs.get(id) || [])])];
}

const migrationsDir = join(ROOT, 'server/supabase/migrations');
function loadMigrationTables() {
  const tables = new Set();
  if (!existsSync(migrationsDir)) return tables;
  for (const name of readdirSync(migrationsDir)) {
    if (!name.endsWith('.sql')) continue;
    const sql = readFileSync(join(migrationsDir, name), 'utf8');
    const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w]*)\s*\.\s*([A-Za-z_][\w]*)/gi;
    for (const m of sql.matchAll(re)) tables.add(`${m[1]}.${m[2]}`.toLowerCase());
  }
  return tables;
}
const migrationTables = loadMigrationTables();
const migrationSchemas = new Set([...migrationTables].map((t) => t.split('.')[0]));
const ENTITY_DOT_RE = /^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)+$/i;
const ENTITY_PATH_RE = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/;

function validateEntities(label, entities) {
  if (!Array.isArray(entities)) return;
  for (const raw of entities) {
    const e = String(raw).trim();
    if (!e) continue;
    if (ENTITY_PATH_RE.test(e)) {
      if (!existsSync(join(ROOT, toPosix(e)))) err(`${label}: entity path missing: ${e}`);
      continue;
    }
    if (ENTITY_DOT_RE.test(e)) {
      const first = e.split('.')[0].toLowerCase();
      if (!migrationSchemas.has(first)) {
        err(`${label}: entity '${e}' references unknown schema '${first}' (no CREATE TABLE ${first}.* in server/supabase/migrations/*.sql)`);
      } else if (!migrationTables.has(e.toLowerCase())) {
        err(`${label}: entity '${e}' has no CREATE TABLE in server/supabase/migrations/*.sql`);
      }
      continue;
    }
    err(`${label}: entity '${e}' is not a greppable identifier (expected schema.table or existing file/path)`);
  }
}

for (const file of flowFiles) {
  const r = rel(file);
  const text = readFileSync(file, 'utf8');
  const fm = parseFrontmatter(text);
  if (!fm) {
    err(`${r}: missing YAML frontmatter`);
    continue;
  }
  const d = fm.data;
  for (const key of ['id', 'title', 'domain', 'tier', 'status', 'evidence', 'roles', 'entities', 'statuses_events', 'contracts', 'source_globs', 'tests', 'adrs', 'last_reviewed']) {
    if (!(key in d)) err(`${r}: frontmatter missing key '${key}'`);
  }
  const parts = r.split('/');
  const domainDir = parts[2];
  const slug = parts[3].replace(/\.md$/, '');
  if (d.id && d.id !== `${domainDir}.${slug}`) err(`${r}: id '${d.id}' must equal '${domainDir}.${slug}'`);
  if (d.status && !STATUSES.has(d.status)) err(`${r}: invalid status '${d.status}'`);
  if (d.evidence && !EVIDENCE.has(d.evidence)) err(`${r}: invalid evidence '${d.evidence}'`);
  if (d.tier && !TIERS.has(d.tier)) err(`${r}: invalid tier '${d.tier}'`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.last_reviewed || '')) err(`${r}: last_reviewed must be YYYY-MM-DD`);

  for (const listKey of ['contracts', 'tests']) {
    for (const p of Array.isArray(d[listKey]) ? d[listKey] : []) {
      if (!existsSync(join(ROOT, toPosix(p)))) err(`${r}: ${listKey} path missing: ${p}`);
    }
  }
  validateEntities(r, d.entities);
  const globs = Array.isArray(d.source_globs) ? d.source_globs : [];
  if (globs.length === 0) err(`${r}: source_globs must list at least one glob`);
  for (const g of globs) {
    if (!globMatchesRepoFile(g)) err(`${r}: source_glob matches 0 files: ${g}`);
  }
  if (d.status === 'VERIFIED' && (!Array.isArray(d.tests) || d.tests.length === 0)) {
    err(`${r}: status VERIFIED requires at least one test in 'tests'`);
  }
  if (fm.lineCount > MAX_FAIL) err(`${r}: ${fm.lineCount} lines exceeds hard limit ${MAX_FAIL}`);
  else if (fm.lineCount > MAX_WARN) warn(`${r}: ${fm.lineCount} lines exceeds soft budget ${MAX_WARN}`);

  const sections = extractSections(fm.body);
  for (const s of REQUIRED_SECTIONS) {
    if (!(s in sections)) err(`${r}: missing required section '## ${s}'`);
  }
  if (d.status === 'MISMATCH_FOUND') {
    const gaps = (sections['Actual Code Today vs. Contract (Gaps Only)'] || '').replace(/<!--.*?-->/gs, '').trim();
    if (!gaps || gaps.length < 20) err(`${r}: status MISMATCH_FOUND requires gap evidence in 'Actual Code Today vs. Contract (Gaps Only)'`);
  }
  const contractText = (sections['Intended Contract'] || '')
    .split('\n')
    .filter((l) => !/^\s*<!--/.test(l))
    .join('\n');
  const lineRef = contractText.match(/[A-Za-z0-9_./-]+\.(?:go|ts|tsx|js|jsx|sql|kt|java):\d+/);
  if (lineRef) err(`${r}: Intended Contract contains volatile file:line reference '${lineRef[0]}' (move it to the Gaps section)`);
  parsedFlows.set(d.id || r, { r, d, text });
}

const indexText = readFileSync(join(FLOW_ROOT, 'INDEX.md'), 'utf8');
const index = parseTable(indexText, '| Flow ID |');
if (!index) err('docs/flows/INDEX.md: flow table not found');
else {
  const seen = new Set();
  for (const row of index.rows) {
    const id = row['Flow ID'];
    if (!id || id.startsWith('<')) continue;
    if (seen.has(id)) err(`docs/flows/INDEX.md: duplicate Flow ID '${id}'`);
    seen.add(id);
    const fileCell = row['File'];
    if (fileCell && fileCell !== '—' && fileCell !== '-') {
      const fileCellPosix = toPosix(fileCell);
      if (!existsSync(join(ROOT, fileCellPosix))) err(`docs/flows/INDEX.md: '${id}' points to missing file ${fileCell}`);
      const flow = parsedFlows.get(id);
      if (!flow) err(`docs/flows/INDEX.md: '${id}' has no spec file at expected location`);
      else if (flow.r !== fileCellPosix) err(`docs/flows/INDEX.md: '${id}' file column '${fileCell}' != actual '${flow.r}'`);
      if (flow) {
        if (row.Status !== flow.d.status) warn(`docs/flows/INDEX.md: '${id}' status '${row.Status}' != spec status '${flow.d.status}'`);
        if ((row.Tier || '').toLowerCase() !== flow.d.tier) warn(`docs/flows/INDEX.md: '${id}' tier '${row.Tier}' != spec tier '${flow.d.tier}'`);
      }
    } else if (parsedFlows.has(id)) {
      err(`docs/flows/INDEX.md: '${id}' has a spec file but File column is empty`);
    }
    const entityCell = row['Shared Entities / Tables'] || '';
    if (entityCell && entityCell !== '—' && entityCell !== '-') {
      validateEntities(`docs/flows/INDEX.md: '${id}'`, entityCell.split(/\s*,\s*/));
    }
    const globsCell = parseGlobCell(row['Source Globs']);
    if (globsCell.length) {
      indexGlobs.set(id, globsCell);
      for (const g of globsCell) {
        if (!globMatchesRepoFile(g)) err(`docs/flows/INDEX.md: '${id}' source_glob matches 0 files: ${g}`);
      }
    }
    indexFlows.set(id, {
      id,
      tier: row.Tier,
      status: row.Status,
      title: id,
      roles: (row.Roles || '').split(/\s*,\s*/).filter(Boolean),
      entities: (entityCell && entityCell !== '—' ? entityCell : '').split(/\s*,\s*/).filter(Boolean),
      statuses_events: (row['Statuses / Events'] || '').split(/\s*,\s*/).filter((s) => s && s !== '—'),
    });
  }
  for (const id of parsedFlows.keys()) if (!seen.has(id)) err(`docs/flows/INDEX.md: flow '${id}' missing from index`);
}

const traceText = readFileSync(join(FLOW_ROOT, 'TRACEABILITY.md'), 'utf8');
const trace = parseTable(traceText, '| Flow ID |');
if (!trace) err('docs/flows/TRACEABILITY.md: table not found');
else {
  const traceIds = new Set();
  for (const row of trace.rows) {
    const id = row['Flow ID'];
    if (!id || id.startsWith('<') || id === '—') continue;
    if (traceIds.has(id)) err(`docs/flows/TRACEABILITY.md: duplicate Flow ID '${id}'`);
    traceIds.add(id);
    const flow = parsedFlows.get(id);
    if (!flow) {
      err(`docs/flows/TRACEABILITY.md: '${id}' has no matching flow spec file`);
      continue;
    }
    const testsCell = row['Test Path(s) & Test Name/ID'] || '';
    if ((row.Status === 'COVERED' || row.Status === 'PARTIAL') && (!testsCell.trim() || testsCell === 'MISSING_TEST')) {
      err(`docs/flows/TRACEABILITY.md: '${id}' status ${row.Status} but no test paths`);
    }
    for (const token of testsCell.split(/,\s*/).map((s) => s.trim()).filter((t) => t && t !== 'MISSING_TEST' && t !== '—' && t !== '-' && !t.includes(' '))) {
      if (!existsSync(join(ROOT, toPosix(token)))) err(`docs/flows/TRACEABILITY.md: '${id}' test path missing: ${token}`);
    }
    const verifyCell = row['Verify Command'] || '';
    if (flow.d.status === 'VERIFIED' && verifyCell.includes('MISSING_TEST')) {
      err(`docs/flows/TRACEABILITY.md: '${id}' is VERIFIED but verify command is MISSING_TEST`);
    }
  }
  for (const id of parsedFlows.keys()) if (!traceIds.has(id)) err(`docs/flows/TRACEABILITY.md: flow '${id}' missing from traceability`);
}

const changesDir = join(FLOW_ROOT, 'changes');
if (existsSync(changesDir)) {
  for (const entry of readdirSync(changesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'archive') continue;
    const deltaFile = join(changesDir, entry.name, 'delta.md');
    const r = rel(deltaFile);
    if (!existsSync(deltaFile)) {
      err(`${rel(join(changesDir, entry.name))}: directory missing delta.md`);
      continue;
    }
    const fm = parseFrontmatter(readFileSync(deltaFile, 'utf8'));
    if (!fm) {
      err(`${r}: missing YAML frontmatter`);
      continue;
    }
    for (const key of ['slug', 'type', 'status', 'affected_flows', 'adrs_needed']) {
      if (!(key in fm.data)) err(`${r}: frontmatter missing key '${key}'`);
    }
    if (fm.data.slug !== entry.name) err(`${r}: slug '${fm.data.slug}' != directory '${entry.name}'`);
    if (!fm.data.status || !['PROPOSED', 'IN_PROGRESS', 'READY_TO_SYNC', 'ARCHIVED'].includes(fm.data.status)) {
      err(`${r}: invalid status '${fm.data.status}'`);
    }
    const affected = Array.isArray(fm.data.affected_flows) ? fm.data.affected_flows : [];
    if (affected.length === 0) err(`${r}: affected_flows must list at least one flow id`);
    for (const id of affected) if (!parsedFlows.has(id) && !index?.rows.some((x) => x['Flow ID'] === id)) err(`${r}: unknown affected flow '${id}'`);
    for (const section of ['Intent & Why', 'Contract Changes', 'Cross-Role Impact Matrix', 'Machine-Contract & Test Plan', 'Sync Checklist']) {
      if (!extractSections(fm.body)[section]) err(`${r}: missing required section '${section}'`);
    }
  }
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log('Usage: node scripts/check-flows.mjs [--impact <path> ...] [--git-diff] [--unmapped]');
  console.log('  (no args)       validate docs/flows specs, INDEX, TRACEABILITY, deltas');
  console.log('  --impact <p>    list flows whose source_globs match given path(s)');
  console.log('  --git-diff      compute impact from uncommitted changed files');
  console.log('  --unmapped      report domain source files not matched by any flow source_globs');
  process.exit(0);
}
if (args.includes('--unmapped')) {
  const files = listAppFiles();
  const allIds = new Set([...parsedFlows.keys(), ...indexGlobs.keys()]);
  const allGlobs = [...allIds].flatMap((id) => flowSourceGlobs(id).map(globToRegex));
  const mapped = [];
  const ignored = [];
  const unmapped = [];
  for (const f of files) {
    if (allGlobs.some((re) => re.test(f))) mapped.push(f);
    else if (isIgnoredInfra(f)) ignored.push(f);
    else unmapped.push(f);
  }
  const denom = mapped.length + unmapped.length;
  const pct = denom ? ((mapped.length / denom) * 100).toFixed(1) : '100.0';
  console.log('\nUnmapped coverage');
  console.log(`  app source roots: ${APP_SOURCE_ROOTS.join(', ')}`);
  console.log(`  ignored dir segments: ${[...IGNORE_DIR_SEGMENTS].join(', ')}`);
  console.log(`  ignored prefixes: ${IGNORE_PREFIXES.join(', ')}`);
  console.log(`  ignored file patterns: ${IGNORE_FILE_PATTERNS.map(String).join(' ')}`);
  console.log(`  total scanned: ${files.length}`);
  console.log(`  mapped via source_globs: ${mapped.length}`);
  console.log(`  intentionally ignored infra: ${ignored.length}`);
  console.log(`  remaining unmapped: ${unmapped.length}`);
  console.log(`  mapped coverage: ${pct}%`);
  if (unmapped.length) {
    const groups = new Map();
    for (const f of unmapped) {
      const dir = f.split('/').slice(0, -1).join('/') || '.';
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push(f);
    }
    console.log('\nRemaining unmapped, grouped by directory:');
    for (const [dir, list] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
      console.log(`  ${dir} (${list.length})`);
      for (const f of list.slice(0, 8)) console.log(`    - ${f}`);
      if (list.length > 8) console.log(`    ... and ${list.length - 8} more`);
    }
  }
}
const impactPaths = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--impact') {
    const next = args[i + 1];
    if (!next || next.startsWith('--')) {
      err('--impact requires at least one path');
    } else {
      while (i + 1 < args.length && !args[i + 1].startsWith('--')) impactPaths.push(args[++i]);
    }
  }
}
if (args.includes('--git-diff')) {
  try {
    const out = execSync('git status --porcelain', { cwd: ROOT, encoding: 'utf8' });
    for (const line of out.split('\n')) {
      const p = line.slice(3).trim();
      if (!p) continue;
      impactPaths.push(p.includes(' -> ') ? p.split(' -> ')[1] : p);
    }
  } catch {
    warn('--git-diff: git status unavailable');
  }
}
if (impactPaths.length > 0) {
  const changed = impactPaths.map((p) => rel(join(ROOT, toPosix(p))));
  console.log(`\nImpact for ${changed.length} path(s):`);

  const sharedKeys = (d) =>
    new Map(
      [...(d.entities || []), ...(d.statuses_events || [])]
        .map((s) => String(s).trim())
        .filter(Boolean)
        .map((s) => [s.toLowerCase(), s]),
    );

  const direct = [];
  for (const [id, { r, d }] of parsedFlows) {
    const globs = flowSourceGlobs(id).map(globToRegex);
    const matched = changed.filter((p) => globs.some((re) => re.test(p)));
    if (matched.length) direct.push({ id, r, d, matched });
  }
  for (const [id, meta] of indexFlows) {
    if (parsedFlows.has(id) || !indexGlobs.has(id)) continue;
    const globs = flowSourceGlobs(id).map(globToRegex);
    const matched = changed.filter((p) => globs.some((re) => re.test(p)));
    if (matched.length) direct.push({ id, r: 'docs/flows/INDEX.md', d: meta, matched });
  }

  console.log('\nDirectly matched:');
  if (!direct.length) console.log('  (none)');
  for (const { id, r, d, matched } of direct) {
    console.log(`\n  ${id} (${d.tier || '?'}, ${d.status || '?'}) — ${d.title || ''}`);
    console.log(`    matched: ${matched.join(', ')}`);
    console.log(`    roles: ${(d.roles || []).join(', ')}`);
    console.log(`    shared entities: ${(d.entities || []).join(', ')}`);
    console.log(`    statuses/events: ${(d.statuses_events || []).join(', ')}`);
    console.log(`    spec: ${r}`);
    console.log(`    tests: ${(d.tests || []).join(', ') || 'MISSING_TEST'}`);
  }

  // 1-hop transitive expansion via shared entities / statuses_events tags.
  const directIds = new Set(direct.map((x) => x.id));
  const transitive = new Map();
  for (const src of direct) {
    const srcKeys = sharedKeys(src.d);
    const candidates = [
      ...[...parsedFlows].map(([id, { r, d }]) => ({ id, r, d })),
      ...[...indexFlows].filter(([id]) => !parsedFlows.has(id)).map(([id, d]) => ({ id, r: 'docs/flows/INDEX.md', d })),
    ];
    for (const { id, r, d } of candidates) {
      if (directIds.has(id)) continue;
      const dstKeys = sharedKeys(d);
      const shared = [];
      for (const [k, original] of srcKeys) {
        if (dstKeys.has(k)) shared.push({ original, dstOriginal: dstKeys.get(k) });
      }
      if (!shared.length) continue;
      if (!transitive.has(id)) transitive.set(id, { id, r, d, via: new Map() });
      const entry = transitive.get(id);
      for (const s of shared) {
        const key = s.original.toLowerCase();
        if (!entry.via.has(key)) entry.via.set(key, { label: s.dstOriginal, sources: new Set() });
        entry.via.get(key).sources.add(src.id);
      }
    }
  }

  console.log('\nTransitively impacted (1-hop via shared entities / statuses_events):');
  if (!transitive.size) console.log('  (none)');
  for (const { id, r, d, via } of transitive.values()) {
    console.log(`\n  ${id} (${d.tier || '?'}, ${d.status || '?'}) — ${d.title || ''}`);
    for (const { label, sources } of via.values()) {
      console.log(`    shared: ${label} (via ${[...sources].join(', ')})`);
    }
    console.log(`    roles: ${(d.roles || []).join(', ')}`);
    console.log(`    spec: ${r}`);
  }
  if (!direct.length && !transitive.size) {
    console.log('  No flow specs matched the changed paths. If behavior changed, add/extend a flow spec.');
  }
}

// Strict JSON delivery binding ledger (docs/ledgers/delivery-binding-ledger.json).
// Agents hand-edit this file; validate shape, ids and evidence/status consistency.
let ledgerCount = 0;
const ledgerPath = join(ROOT, 'docs/ledgers/delivery-binding-ledger.json');
if (existsSync(ledgerPath)) {
  try {
    const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
    const items = Array.isArray(ledger.items) ? ledger.items : null;
    if (!items) {
      err('ledger: items must be an array');
    } else {
      ledgerCount = items.length;
      const batches = new Set(ledger.allowedBatches || []);
      const statuses = new Set(ledger.allowedStatuses || []);
      const ids = new Set();
      const required = ['id', 'batch', 'capability', 'layer_refs', 'status', 'binary_gate', 'evidence', 'locked_rule'];
      for (const item of items) {
        const tag = item && item.id ? item.id : '(missing id)';
        for (const key of required) {
          if (!(key in item)) err(`ledger ${tag}: missing key ${key}`);
        }
        if (ids.has(item.id)) err(`ledger ${tag}: duplicate id`);
        ids.add(item.id);
        if (batches.size && !batches.has(item.batch)) err(`ledger ${tag}: unknown batch ${item.batch}`);
        if (statuses.size && !statuses.has(item.status)) err(`ledger ${tag}: unknown status ${item.status}`);
        const layers = item.layer_refs || {};
        for (const layer of ['mobile', 'web', 'gateway', 'db', 'seed', 'test']) {
          if (!Array.isArray(layers[layer])) err(`ledger ${tag}: layer_refs.${layer} must be an array`);
        }
        if (typeof item.binary_gate !== 'string' || !item.binary_gate.trim()) err(`ledger ${tag}: binary_gate must be a non-empty shell command`);
        if (item.status === 'VERIFIED') {
          const ev = item.evidence;
          if (!ev || typeof ev !== 'object' || ev.exit_code !== 0 || !ev.gate || !ev.count) {
            err(`ledger ${tag}: VERIFIED requires evidence {gate, exit_code: 0, count}`);
          }
        } else if (item.evidence !== null) {
          err(`ledger ${tag}: evidence must be null unless status is VERIFIED`);
        }
      }
    }
  } catch (e) {
    err(`ledger: invalid JSON (${e.message})`);
  }
}

for (const w of warnings) console.log(`WARN  ${w}`);
for (const e of errors) console.log(`ERROR ${e}`);
console.log(`\ncheck-flows: ${parsedFlows.size} flow specs, ${ledgerCount} ledger item(s), ${errors.length} error(s), ${warnings.length} warning(s)`);
process.exit(errors.length ? 1 : 0);
