#!/usr/bin/env node
// Zero-omission repo inventory. Parses source files on disk (never a hand-typed list) and emits
// e2e/artifacts/action-inventory.json. Modes:
//   node scripts/inventory-actions.mjs                 -> write JSON + print summary
//   node scripts/inventory-actions.mjs --write-todos   -> also render the inventory block in /TODOS.md
//   node scripts/inventory-actions.mjs --verify-todos  -> exit 1 if any discovered item is missing from /TODOS.md
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = process.cwd();
const OUT = path.join(ROOT, 'e2e/artifacts/action-inventory.json');
const TODOS = path.join(ROOT, 'TODOS.md');
const args = new Set(process.argv.slice(2));
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.next', '.git', 'dist', 'build', 'graphify-out', 'artifacts', 'test-results'].includes(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const read = (p) => fs.readFileSync(p, 'utf8');
const lines = (p) => read(p).split(/\r?\n/);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'root';
const idHash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 6);

// ---------------------------------------------------------------- action extraction
const ACTION_PATTERNS = [
  /onPress\s*=\s*/, /onClick\s*=\s*/, /onSubmit\s*=\s*/, /onChangeText\s*=\s*/, /onChange\s*=\s*/,
  /onValueChange\s*=\s*/, /onToggle\s*=\s*/, /onRefresh\s*=\s*/, /onEndReached\s*=\s*/,
  /onConfirm\s*=\s*/, /onLongPress\s*=\s*/, /onScroll\s*=\s*/, /<form\b/, /<button\b/, /<Link\b/,
  /<Pressable\b/, /<TextInput\b/, /<Switch\b/, /<Checkbox\b/, /<Modal\b/, /<BottomSheet\b/,
  /<Drawer\b/, /<Tabs?\b/, /<Select\b/, /Linking\.openURL\s*\(/, /Share\.share\s*\(/,
  /Clipboard\.setString\s*\(/, /launchImageLibrary\s*\(/, /launchCamera\s*\(/,
  /navigation\.(navigate|push|replace|goBack)\s*\(/, /router\.(push|replace|back)\s*\(/,
  /fetch\s*\(/, /\.mutate\s*\(/, /reanimated|Swipeable|PanResponder|Gesture\./,
];

function classifyHandler(snippet, fileHasMock) {
  const s = snippet.trim();
  if (fileHasMock || /\b(MOCK_|mockData|fakeData|TODO:\s*mock|stubHandler)\b/i.test(s)) return 'DEAD_STUB/MOCK';
  if (/^\(\)\s*=>\s*\{\s*\}/.test(s) || /^\(\)\s*=>\s*null$/.test(s) || /^undefined$/.test(s)) return 'DEAD_STUB/MOCK';
  if (/(gateway|GatewayClient|\.service\.|api\.|fetch\(|\.mutate\(|\.post\(|\.put\(|\.delete\(|http<|submit|upload|createBooking|placeOrder|verifyOtp)/i.test(s)) return 'WIRED_REAL';
  if (/(navigation\.|router\.|Linking\.|Share\.|Clipboard\.|launchImage|launchCamera|onSubmit|formAction)/.test(s)) return 'WIRED_REAL';
  if (/(setShow|setOpen|setVisible|setModal|toggle|goBack|setTab|setSelected|setFilter|onClose|setState|setBusy)/.test(s)) return 'UI_LOCAL';
  return 'UI_LOCAL';
}

function extractActions(file) {
  const src = read(file);
  const ls = src.split(/\r?\n/);
  const fileHasMock = /\b(MOCK_|mockData|fakeData|TODO:\s*mock|stubHandler)\b/.test(src);
  const actions = [];
  for (let i = 0; i < ls.length; i++) {
    const line = ls[i];
    for (const re of ACTION_PATTERNS) {
      if (!re.test(line)) continue;
      const trimmed = line.trim().slice(0, 180);
      const handlerMatch = line.match(/(?:onPress|onClick|onSubmit|onChangeText|onChange|onValueChange|onToggle|onRefresh|onEndReached|onConfirm|onLongPress)\s*=\s*\{?([^}\n]*)/);
      const snippet = handlerMatch ? handlerMatch[1] : trimmed;
      const kind = trimmed.startsWith('<form') ? 'form'
        : trimmed.startsWith('<button') ? 'button'
        : trimmed.startsWith('<Link') ? 'link'
        : trimmed.startsWith('<Modal') || trimmed.startsWith('<BottomSheet') ? 'modal/sheet'
        : trimmed.startsWith('<Switch') || trimmed.startsWith('<Checkbox') ? 'toggle'
        : trimmed.startsWith('<TextInput') ? 'input'
        : /Linking\.|Share\.|Clipboard\.|launch(Image|Camera)/.test(line) ? 'device'
        : /navigation\.|router\./.test(line) ? 'navigation'
        : /fetch\(|\.mutate\(/.test(line) ? 'network'
        : /Swipeable|PanResponder|Gesture\.|onScroll/.test(line) ? 'gesture'
        : 'press';
      actions.push({
        kind,
        source: `${rel(file)}:${i + 1}`,
        snippet: snippet.slice(0, 140),
        classification: classifyHandler(snippet, fileHasMock),
      });
      break;
    }
  }
  const seen = new Set();
  return actions.filter((a) => {
    const key = `${a.kind}|${a.snippet}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---------------------------------------------------------------- surfaces
const items = [];
const pushItem = (o) => items.push(o);

for (const f of walk(path.join(ROOT, 'client/web/landingpage/src/routes')).filter((p) => /\.(tsx|ts)$/.test(p) && !p.endsWith('__root.tsx'))) {
  const route = '/' + rel(f).replace(/^client\/web\/landingpage\/src\/routes\//, '').replace(/\.(tsx|ts)$/, '').replace(/(^|\/)index$/, '').replace(/\/$/, '');
  pushItem({ surface: 'landing', page: route || '/', file: rel(f), role: 'public', actions: extractActions(f) });
}

const platformApp = path.join(ROOT, 'client/web/platform/app');
for (const f of walk(platformApp)) {
  const r = rel(f).replace(/^client\/web\/platform\/app/, '');
  if (f.endsWith('page.tsx')) {
    const route = r.replace(/\/page\.tsx$/, '') || '/';
    const clientFile = path.join(path.dirname(f), 'page.client.tsx');
    const role = route.startsWith('/admin/super') ? 'SUPER_ADMIN'
      : route.startsWith('/admin/district') ? 'DISTRICT_ADMIN'
      : route.startsWith('/admin') ? 'ADMIN'
      : route.startsWith('/seller') ? 'SELLER'
      : 'PUBLIC';
    let actions = extractActions(f);
    if (fs.existsSync(clientFile)) {
      actions = actions.concat(extractActions(clientFile));
    }
    pushItem({ surface: route.startsWith('/admin') ? 'admin-portal' : route.startsWith('/seller') ? 'seller-web' : 'platform-web', page: route, file: rel(f), role, actions });
  } else if (/\/route\.tsx?$/.test(f)) {
    const route = r.replace(/\/route\.tsx?$/, '') || '/';
    const methods = [...read(f).matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)/g)].map((m) => m[1]);
    pushItem({ surface: 'platform-api', page: `API ${route}`, file: rel(f), role: 'SERVER', actions: methods.map((m) => ({ kind: 'api', source: rel(f), snippet: `${m} ${route}`, classification: 'API_ONLY' })) });
  }
}

for (const f of walk(path.join(ROOT, 'client/mobile/src')).filter((p) => /\.tsx$/.test(p))) {
  const r = rel(f);
  const base = path.basename(f);
  const isScreen = /Screen\.tsx$/.test(base);
  const isSheet = /(Sheet|Modal|Gate|Host|CockpitTabs|Shell)\.tsx$/.test(base);
  if (!isScreen && !isSheet) continue;
  if (r.startsWith('client/mobile/src/delivery/')) {
    pushItem({ surface: 'delivery-app', page: base.replace(/\.tsx$/, ''), file: r, role: 'DELIVERY_PARTNER', actions: extractActions(f) });
  } else if (r.includes('seller-partner') || r.includes('seller-onboarding')) {
    pushItem({ surface: 'seller-app', page: base.replace(/\.tsx$/, ''), file: r, role: 'SELLER', actions: extractActions(f) });
  } else {
    pushItem({ surface: 'customer-app', page: base.replace(/\.tsx$/, ''), file: r, role: 'CUSTOMER', actions: extractActions(f) });
  }
}

for (const f of walk(path.join(ROOT, 'client/mobile/android')).filter((p) => /\.(kt|java|xml)$/.test(p))) {
  const src = read(f);
  if (/(WebView|WebShell|SellerShell|FirebaseMessagingService|Alarm|Bridge)/i.test(path.basename(f)) || /WebView|SellerBridge|FCM/i.test(src)) {
    const a = extractActions(f);
    pushItem({ surface: 'seller-webshell-android', page: path.basename(f), file: rel(f), role: 'SELLER_ANDROID', actions: a.length ? a : [{ kind: 'native', source: rel(f), snippet: path.basename(f), classification: 'WIRED_REAL' }] });
  }
}

// Go gateway routes with a light chi Route()/Group() prefix stack
const goFiles = walk(path.join(ROOT, 'server/gateway/internal')).filter((p) => p.endsWith('.go') && !p.endsWith('_test.go'));
const goRoutes = [];
for (const f of goFiles) {
  const ls = lines(f);
  const stack = [];
  let depth = 0;
  for (let i = 0; i < ls.length; i++) {
    const line = ls[i];
    const routeM = line.match(/\.(?:Route|Group)\(\s*"([^"]*)"/);
    if (routeM) stack.push({ depth, prefix: routeM[1] });
    const m = line.match(/\b[A-Za-z_][A-Za-z0-9_]*\.(Get|Post|Put|Patch|Delete|Head|Options)\(\s*"([^"]*)"/);
    if (m) {
      const prefix = stack.map((s) => s.prefix).join('');
      goRoutes.push({ method: m[1].toUpperCase(), path: (prefix + m[2]).replace(/\/+/g, '/'), file: rel(f), line: i + 1 });
    }
    const ml = line.match(/\.(Get|Post|Put|Patch|Delete)\(\s*$/);
    if (ml && /^\s*"[^"]*"/.test(ls[i + 1] || '')) {
      const p2 = ls[i + 1].match(/^\s*"([^"]*)"/)[1];
      const prefix = stack.map((s) => s.prefix).join('');
      goRoutes.push({ method: ml[1].toUpperCase(), path: (prefix + p2).replace(/\/+/g, '/'), file: rel(f), line: i + 1 });
    }
    for (const ch of line) {
      if (ch === '{' || ch === '(') depth++;
      if (ch === '}' || ch === ')') {
        depth--;
        while (stack.length && depth <= stack[stack.length - 1].depth) stack.pop();
      }
    }
  }
}
const clientCorpus = [
  ...walk(path.join(ROOT, 'client/mobile/src')),
  ...walk(path.join(ROOT, 'client/web/platform/app')),
  ...walk(path.join(ROOT, 'client/web/platform/src')),
  ...walk(path.join(ROOT, 'client/web/landingpage/src')),
].filter((p) => /\.(ts|tsx|js|jsx)$/.test(p)).map((p) => read(p)).join('\n');

const seenGo = new Set();
for (const r of goRoutes) {
  const key = `${r.method} ${r.path}`;
  if (seenGo.has(key)) continue;
  seenGo.add(key);
  const generic = r.path.replace(/\{[^}]+\}/g, '').replace(/\/$/, '');
  const connected = generic.length > 1 && clientCorpus.includes(generic);
  pushItem({
    surface: 'go-gateway',
    page: key,
    file: r.file,
    role: 'SERVER',
    actions: [{ kind: 'api', source: `${r.file}:${r.line}`, snippet: key, classification: connected ? 'WIRED_REAL' : 'API_ONLY' }],
  });
}

const sqlTables = new Map();
for (const f of walk(path.join(ROOT, 'server/supabase/migrations')).filter((p) => p.endsWith('.sql'))) {
  const src = read(f);
  for (const m of src.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?([a-z_]+\.[a-z_]+)/gi)) {
    if (!sqlTables.has(m[1])) sqlTables.set(m[1], rel(f));
  }
}
const sqlItems = [...sqlTables.entries()].map(([t, f]) => ({
  surface: 'sql-table', page: t, file: f, role: 'DB',
  actions: [{ kind: 'sql', source: f, snippet: `table ${t}`, classification: 'API_ONLY' }],
}));

const CONNECTIONS = [
  ['order lifecycle (single + split cart)', 'client/mobile/src/features/cart', 'server/gateway/internal/delivery', '/delivery/'],
  ['Valkey OTP pickup (seller -> Rider)', 'client/mobile/src/delivery/screens/OrderDetailsScreen.tsx', 'server/gateway/internal/platform/cache/pickup_otp.go', '/pickup/verify'],
  ['drop OTP/photo delivery', 'client/mobile/src/delivery/screens/OrderDetailsScreen.tsx', 'server/gateway/internal/delivery/handover.go', '/drop-photo'],
  ['COD_CASH + COD_UPI rider QR payment', 'client/mobile/src/delivery/screens/PaymentQrScreen.tsx', 'server/gateway/internal/delivery/payout_money.go', '/delivery/me/upi-qr'],
  ['cancel / reassign / RTO', 'client/web/platform/app/admin', 'server/gateway/internal/delivery', '/cancel'],
  ['SweepGhostRiders + 5-min stale alert', 'server/gateway/internal/delivery', 'server/gateway/internal/delivery/lifecycle_hardening_test.go', 'sweep'],
  ['PUT /delivery/availability guard', 'client/mobile/src/features/delivery-partner/availability.ts', 'server/gateway/internal/delivery/handler.go', '/delivery/availability'],
  ['tel: visibility windows & scrub', 'client/mobile/src/delivery', 'server/gateway/internal/delivery', '/delivery/me'],
  ['incentives: admin rules -> rider progress -> pocket payout', 'client/web/platform/src/components/delivery/DeliveryControlsBoard.tsx', 'server/gateway/internal/delivery/incentive_wave2b.go', '/delivery/incentives/progress'],
  ['SDUI Studio <-> Gateway <-> Customer App', 'client/web/platform/app/admin', 'server/gateway/internal', '/sdui/epoch'],
  ['Pharma Rx upload -> quote -> approve/pay -> deliver', 'client/mobile/src/features/pharma', 'server/gateway/internal/delivery', '/delivery/'],
  ['Onboarding web/app + CORS/KYC/IFSC/Maps', 'client/web/landingpage', 'server/gateway/internal/delivery', '/delivery/register'],
  ['Tax / Offers / PPC / Weather / Festival / Contract tiers', 'client/web/platform/app/admin', 'server/gateway/internal', '/app-config'],
  ['Food subcategory (m.created_at)', 'client/mobile/src/features/food', 'server/gateway/internal/catalog', '/categories/'],
  ['District vertical toggles', 'client/web/platform/app/admin', 'server/gateway/internal', '/districts'],
  ['Favourites', 'client/mobile/src/features/favourites', 'server/gateway/internal', '/favourites'],
  ['Share (zero-PII, OS share sheet)', 'client/mobile/src', 'server/gateway/internal/platform', 'os-share'],
  ['Support tickets', 'client/mobile/src/features', 'server/gateway/internal', '/support'],
  ['Notifications/Push (USAGE_ALARM)', 'client/mobile/src', 'server/gateway/internal', '/notifications'],
  ['Face Gate (face_verified_at, maxImages 6, TFLite personas)', 'client/mobile/src/delivery/face', 'server/gateway/internal/delivery', '/delivery/face'],
  ['Rider payment QR app-config (Super Admin)', 'client/web/platform/app/admin/super/app-config', 'server/gateway/internal/delivery/overhaul.go', '/app-config/delivery-upi-qr'],
];
const connectionItems = CONNECTIONS.map(([name, producer, consumer, routeHint], idx) => {
  const hasProducer = fs.existsSync(path.join(ROOT, producer)) || walk(path.join(ROOT, producer)).length > 0;
  const hasConsumer = fs.existsSync(path.join(ROOT, consumer)) || walk(path.join(ROOT, consumer)).length > 0;
  const routeSeen = [...seenGo].some((k) => k.toLowerCase().includes(routeHint.toLowerCase()));
  return {
    surface: 'cross-platform', page: `${String(idx + 1).padStart(2, '0')} ${name}`, file: `${producer} -> ${consumer}`, role: 'CROSS',
    actions: [{ kind: 'connection', source: producer, snippet: `${producer} -> ${consumer}`, classification: hasProducer && hasConsumer && (routeSeen || routeHint === 'sweep' || routeHint === 'os-share') ? 'WIRED_REAL' : 'BROKEN_STATUS' }],
  };
});

const SURFACE_PREFIX = {
  landing: 'LANDING', 'platform-web': 'WEB', 'seller-web': 'SELLER-WEB', 'admin-portal': 'ADMIN', 'platform-api': 'API',
  'customer-app': 'CUST', 'delivery-app': 'DELIV', 'seller-app': 'SELLER-APP', 'seller-webshell-android': 'WEBSHELL',
  'go-gateway': 'GO', 'sql-table': 'SQL', 'cross-platform': 'XPLAT',
};
function videoPath(surface, page) {
  const p = slug(page);
  switch (surface) {
    case 'landing': return `e2e/videos/public-landing/${p}.webm`;
    case 'customer-app': return `e2e/videos/customer-app/${p}.webm`;
    case 'seller-web': return `e2e/videos/seller-web/${p}.webm`;
    case 'seller-webshell-android': return `e2e/videos/seller-webshell-android/${p}.mp4`;
    case 'delivery-app': return `e2e/videos/delivery-app/${p}.webm`;
    case 'admin-portal': return `e2e/videos/admin-portals/super-admin/${p}.webm`;
    case 'cross-platform': return `e2e/videos/cross-platform-journeys/${p}.webm`;
    default: return '';
  }
}
function seedFor(surface) {
  if (surface === 'landing') return 'public';
  if (surface === 'delivery-app') return 'e2e-rider-rich + e2e-rider-empty';
  if (surface === 'customer-app') return 'e2e-cust-rich + e2e-cust-empty';
  if (surface === 'seller-web') return 'e2e-seller-rich + e2e-seller-empty';
  if (surface === 'admin-portal') return 'all 10 auth.go roles (0-grant, partial DISTRICT_SUB_ADMIN)';
  if (surface === 'go-gateway' || surface === 'platform-api') return 'seeded E2E dataset';
  return '—';
}
const testFiles = [
  ...walk(path.join(ROOT, 'e2e/tests')),
  ...walk(path.join(ROOT, 'client/mobile/src')).filter((p) => /__tests__.*\.(tsx?|js)$/.test(p)),
  ...walk(path.join(ROOT, 'client/web/platform')).filter((p) => /\.(test|spec)\.(tsx?|js)$/.test(p) && !p.includes('node_modules')),
].map((p) => rel(p));
function testFor(page) {
  const token = slug(page).split('-').slice(0, 3).join('-');
  if (!token) return '—';
  return testFiles.find((t) => t.toLowerCase().includes(token)) || '—';
}
const viewports = '360x800, 390x844, 768x1024, 1280x800, 1440x900; light+dark (mobile)';

const all = [...items, ...sqlItems, ...connectionItems].map((it) => {
  const prefix = SURFACE_PREFIX[it.surface] || 'ITEM';
  const id = `${prefix}-${slug(it.page)}-${idHash(`${it.surface}|${it.page}|${it.file}`)}`.toUpperCase();
  const classes = it.actions.map((a) => a.classification);
  const broken = classes.includes('DEAD_STUB/MOCK') || classes.includes('BROKEN_STATUS');
  return {
    id,
    surface: it.surface,
    pageOrScreen: it.page,
    file: it.file,
    role: it.role,
    actions: it.actions,
    actionCount: it.actions.length,
    crossAppTarget: it.surface === 'cross-platform' ? it.file : (it.actions.map((a) => a.kind).filter((k, i, arr) => arr.indexOf(k) === i).join(',') || '—'),
    seed: seedFor(it.surface),
    testFile: testFor(it.page),
    videoPath: videoPath(it.surface, it.page),
    geometryThemeViewports: ['go-gateway', 'sql-table', 'platform-api'].includes(it.surface) ? 'API only' : viewports,
    status: broken ? 'BROKEN_STATUS' : 'PENDING',
  };
});

const bySurface = {};
for (const it of all) {
  bySurface[it.surface] = bySurface[it.surface] || { items: 0, actions: 0, wired: 0, ui: 0, apiOnly: 0, broken: 0 };
  const b = bySurface[it.surface];
  b.items++;
  b.actions += it.actionCount;
  b.wired += it.actions.filter((a) => a.classification === 'WIRED_REAL').length;
  b.ui += it.actions.filter((a) => a.classification === 'UI_LOCAL').length;
  b.apiOnly += it.actions.filter((a) => a.classification === 'API_ONLY').length;
  b.broken += it.actions.filter((a) => ['DEAD_STUB/MOCK', 'BROKEN_STATUS'].includes(a.classification)).length;
}
const inventory = {
  generatedAt: new Date().toISOString(),
  generator: 'scripts/inventory-actions.mjs',
  totals: { items: all.length, actions: all.reduce((n, i) => n + i.actionCount, 0), goRoutes: seenGo.size, sqlTables: sqlTables.size },
  bySurface,
  items: all,
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(inventory, null, 2) + '\n');

if (args.has('--write-todos')) {
  let doc = fs.existsSync(TODOS) ? read(TODOS) : '';
  const start = '<!-- INVENTORY:START -->';
  const end = '<!-- INVENTORY:END -->';
  const block = renderTodoBlock(all);
  doc = doc.includes(start) && doc.includes(end)
    ? doc.slice(0, doc.indexOf(start)) + start + '\n' + block + '\n' + end + doc.slice(doc.indexOf(end) + end.length)
    : (doc ? doc + '\n\n' : '') + start + '\n' + block + '\n' + end + '\n';
  fs.writeFileSync(TODOS, doc);
}
if (args.has('--verify-todos')) {
  if (!fs.existsSync(TODOS)) {
    console.error('TODOS.md missing');
    process.exit(1);
  }
  const doc = read(TODOS);
  const missing = all.filter((it) => !doc.includes(`| ${it.id} |`));
  if (missing.length) {
    console.error(`--verify-todos: ${missing.length} item(s) missing from TODOS.md`);
    for (const m of missing.slice(0, 25)) console.error(`  ${m.id} (${m.surface}: ${m.pageOrScreen})`);
    process.exit(1);
  }
  console.log(`--verify-todos: OK — all ${all.length} discovered items are listed in TODOS.md`);
}

console.log(JSON.stringify(inventory.totals));
for (const [k, v] of Object.entries(bySurface).sort()) console.log(`${k}: ${v.items} items, ${v.actions} actions (wired ${v.wired}, ui ${v.ui}, api-only ${v.apiOnly}, broken ${v.broken})`);
console.log(`wrote ${rel(OUT)}`);

function esc(s) { return String(s ?? '—').replace(/\|/g, '\\|').replace(/\n/g, ' '); }
function renderTodoBlock(list) {
  const rows = [
    '| ID | Surface | Page/Screen | Role | Exact Actions | Cross-App Target | Seed | Test File | Canonical Video Path | Geometry + Theme Viewports | Status |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const it of list) {
    const acts = it.actions.map((a) => `${a.kind}:${a.classification} (${a.source})`).join('; ');
    rows.push(`| ${it.id} | ${esc(it.surface)} | ${esc(it.pageOrScreen)} | ${esc(it.role)} | ${esc(acts.slice(0, 600))} | ${esc(it.crossAppTarget)} | ${esc(it.seed)} | ${esc(it.testFile)} | ${esc(it.videoPath)} | ${esc(it.geometryThemeViewports)} | ${it.status} |`);
  }
  return rows.join('\n');
}
