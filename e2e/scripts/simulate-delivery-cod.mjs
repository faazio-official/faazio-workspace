#!/usr/bin/env node
// Standalone delivery COD/incentives simulation against the local E2E gateway.
// Usage: node e2e/scripts/simulate-delivery-cod.mjs
// Exits 0 when every invariant holds, 1 otherwise.
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const GATEWAY = process.env.E2E_GATEWAY_URL ?? "http://127.0.0.1:28080";
const RIDER_PHONE = "+919000000101";

function readEnvFile(name) {
  const path = join(ROOT, "e2e", "artifacts", name);
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

const testEnv = readEnvFile("test-env.sh");
const pgEnv = readEnvFile("pg.env");
const SECRET = process.env.E2E_SUPABASE_JWT_SECRET ?? testEnv.E2E_SUPABASE_JWT_SECRET;
const PG_USER = process.env.POSTGRES_USER ?? pgEnv.POSTGRES_USER ?? "postgres";
const PG_DB = process.env.POSTGRES_DB ?? pgEnv.POSTGRES_DB ?? "faazio";

const failures = [];
function check(name, cond, detail = "") {
  if (cond) console.log(`ok   - ${name}`);
  else {
    failures.push(`${name}${detail ? ` (${detail})` : ""}`);
    console.log(`FAIL - ${name}${detail ? ` (${detail})` : ""}`);
  }
}

function riderToken(phone, sub) {
  if (!SECRET) throw new Error("E2E_SUPABASE_JWT_SECRET missing (source e2e/artifacts/test-env.sh)");
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ sub, phone, iat: now, exp: now + 3600 });
  const sig = createHmac("sha256", SECRET).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

function psql(sql) {
  return execFileSync(
    "docker",
    ["exec", "faazio-e2e-postgres-1", "psql", "-v", "ON_ERROR_STOP=1", "-U", PG_USER, "-d", PG_DB, "-Atc", sql],
    { encoding: "utf8" },
  ).trim();
}

async function json(path, init = {}) {
  const res = await fetch(`${GATEWAY}${path}`, init);
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

async function main() {
  const seededAuth = { Authorization: `Bearer ${riderToken(RIDER_PHONE, "e2e-rider-sim-script")}` };

  const cfg = await json("/app-config/delivery-upi-qr");
  check("public delivery UPI QR config 200", cfg.status === 200 && typeof cfg.body?.qrUrl === "string");

  for (const [method, path, data] of [
    ["PUT", "/delivery/me/upi-qr", { url: "https://e2e.local/qr.png", assetId: "" }],
    ["GET", "/delivery/me/incentives"],
    ["GET", "/delivery/incentives/progress"],
    ["GET", "/admin/delivery/incentive-rules"],
  ]) {
    const res = await json(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: data ? JSON.stringify(data) : undefined,
    });
    check(`anonymous ${method} ${path} is 401`, res.status === 401, `got ${res.status}`);
  }

  const badQr = await json("/delivery/me/upi-qr", {
    method: "PUT",
    headers: { ...seededAuth, "Content-Type": "application/json" },
    body: JSON.stringify({ url: "not-a-url", assetId: "" }),
  });
  check("invalid rider UPI QR is 400 not 500", badQr.status === 400 || badQr.status === 422, `got ${badQr.status}`);

  const me = await json("/delivery/me", { headers: seededAuth });
  check("rider /delivery/me resolves e2e-rider-a", me.status === 200 && me.body?.riderId === "e2e-rider-a");

  const prefix = `e2e-script-${Date.now()}`;
  const riderId = `${prefix}-rider`;
  const phone = `+9199${String(Date.now()).slice(-8)}`;
  const simToken = riderToken(phone, `${prefix}-auth`);
  const auth = { Authorization: `Bearer ${simToken}` };
  psql(`
    insert into delivery.delivery_boys (rider_id, phone, full_name, state_code, hub_zone, status)
    values ('${riderId}', '${phone}', 'E2E Script Rider', 'TN', 'zn_tn_try_lalgudi', 'ACTIVE')
  `);

  const upiAmount = 4321;
  const cashAmount = 2109;
  const makeFixture = (suffix, amount) => {
    const co = `${prefix}-${suffix}-co`;
    const dlv = `${prefix}-${suffix}-dlv`;
    const stop = `${prefix}-${suffix}-stop`;
    psql(`
      insert into checkout.orders (
        order_id, order_number, user_id, placed_at, status, total_paisa, vendor_store_ids, created_at,
        taxable_value_paisa, product_tax_paisa, platform_fee_paisa, platform_gst_paisa, delivery_fee_paisa,
        tcs_paisa, tds_paisa, total_charged_paisa, delivery_surge_paisa, delivery_surge_reason, payment_status,
        estimated_prep_mins, payment_mode, collected_amount_paisa, coupon_code, tip_paisa, route_provider,
        quote_hash, published_scope, cancellation_reason, pharmacist_name, pharmacist_reg_no,
        drug_schedule_flagged, discount_seller_paisa, discount_platform_paisa, rider_weather_bonus_paisa
      )
      select '${co}', '#${co}', user_id, now(), 'ACCEPTED', ${amount}, vendor_store_ids, now(),
             0, 0, 0, 0, 0, 0, 0, ${amount}, 0, 'weather_degraded', 'PAID', 15, 'COD_CASH', 0, '', 0,
             'h3_fallback', '', true, '', '', '', false, 0, 0, 0
        from checkout.orders limit 1;
      insert into delivery.delivery_orders (
        order_id, customer_order_id, store_id, rider_id, status, payment_method, require_otp,
        payment_required, payment_received, collected_mode, collected_amount_paisa,
        cod_cash_collected_paisa, cod_upi_collected_paisa
      )
      select '${dlv}', '${co}', store_id, '${riderId}', 'ACCEPTED', 'COD', false, true, false, NULL, 0, 0, 0
        from delivery.delivery_orders limit 1;
      insert into delivery.delivery_stops (
        stop_id, delivery_order_id, sequence, stop_type, status, label, address, customer_name, customer_phone
      ) values ('${stop}', '${dlv}', 2, 'DROP', 'PENDING', '', '', '', '');
    `);
    return { co, dlv, stop };
  };

  try {
    const before = await json("/delivery/cod/summary", { headers: auth });
    check(
      "cod summary exposes integer cash/UPI buckets",
      before.status === 200 &&
        Number.isInteger(before.body?.codCashCollectedPaisa) &&
        Number.isInteger(before.body?.codUpiCollectedPaisa) &&
        before.body?.codCashCollectedPaisa === 0 &&
        before.body?.codUpiCollectedPaisa === 0,
    );

    const upi = makeFixture("upi", upiAmount);
    const upiRes = await json(`/delivery/${upi.dlv}/stop/${upi.stop}/payment-received`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "UPI_QR", amountPaisa: upiAmount }),
    });
    check("UPI_QR payment-received 200", upiRes.status === 200, `got ${upiRes.status}`);
    const upiRow = psql(
      `select collected_mode || '|' || cod_cash_collected_paisa || '|' || cod_upi_collected_paisa || '|' || (select payment_mode::text from checkout.orders where order_id='${upi.co}') from delivery.delivery_orders where order_id='${upi.dlv}'`,
    );
    check("UPI_QR tracked as COD_UPI in UPI bucket", upiRow === `UPI_QR|0|${upiAmount}|COD_UPI`, upiRow);

    const cash = makeFixture("cash", cashAmount);
    const cashRes = await json(`/delivery/${cash.dlv}/stop/${cash.stop}/payment-received`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "CASH", amountPaisa: cashAmount }),
    });
    check("CASH payment-received 200", cashRes.status === 200, `got ${cashRes.status}`);
    const cashRow = psql(
      `select collected_mode || '|' || cod_cash_collected_paisa || '|' || cod_upi_collected_paisa || '|' || (select payment_mode::text from checkout.orders where order_id='${cash.co}') from delivery.delivery_orders where order_id='${cash.dlv}'`,
    );
    check("CASH tracked as COD_CASH in cash bucket", cashRow === `CASH|${cashAmount}|0|COD_CASH`, cashRow);

    const after = await json("/delivery/cod/summary", { headers: auth });
    check(
      "cod summary buckets equal collected cash and UPI",
      after.body.codUpiCollectedPaisa === upiAmount &&
        after.body.codCashCollectedPaisa === cashAmount &&
        after.body.heldPaisa === upiAmount + cashAmount,
      JSON.stringify(after.body),
    );
    const conserved = psql(
      `select coalesce(sum(cod_cash_collected_paisa + cod_upi_collected_paisa), 0) = coalesce(sum(collected_amount_paisa), 0) from delivery.delivery_orders where rider_id='${riderId}'`,
    );
    check("db bucket conservation cash+upi=collected", conserved === "t", conserved);
  } finally {
    psql(`
      delete from delivery.delivery_stops where stop_id like '${prefix}%';
      delete from delivery.delivery_orders where order_id like '${prefix}%';
      delete from checkout.orders where order_id like '${prefix}%';
      delete from delivery.delivery_boys where rider_id like '${prefix}%';
    `);
  }

  const incentives = await json("/delivery/me/incentives", { headers: seededAuth });
  check(
    "rider incentives rules + accruedPaisa + history",
    incentives.status === 200 &&
      Array.isArray(incentives.body?.rules) &&
      incentives.body.rules.length > 0 &&
      Number.isInteger(incentives.body?.accruedPaisa) &&
      Array.isArray(incentives.body?.history),
  );

  const payouts = await json("/delivery/payouts/summary", { headers: seededAuth });
  check(
    "payouts summary has incentive paisa fields",
    payouts.status === 200 &&
      Number.isInteger(payouts.body?.incentivesAccruedPaisa) &&
      Number.isInteger(payouts.body?.incentivesPaidPaisa),
  );

  if (failures.length) {
    console.error(`\n${failures.length} simulation invariant(s) failed:`);
    for (const f of failures) console.error(` - ${f}`);
    process.exit(1);
  }
  console.log("\nAll delivery COD/UPI/incentive simulation invariants passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
