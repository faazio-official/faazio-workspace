import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const GATEWAY = process.env.E2E_GATEWAY_URL;
const RIDER_ID = "e2e-rider-a";
const RIDER_PHONE = "+919000000101";

function pgCredentials(): { user: string; db: string } {
  const raw = readFileSync(join(ROOT, "e2e/artifacts/pg.env"), "utf8");
  const map: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) map[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return { user: map.POSTGRES_USER ?? "postgres", db: map.POSTGRES_DB ?? "faazio" };
}

function psql(sql: string): string {
  const { user, db } = pgCredentials();
  return execFileSync(
    "docker",
    ["exec", "faazio-e2e-postgres-1", "psql", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", db, "-Atc", sql],
    { encoding: "utf8" },
  ).trim();
}

function riderToken(phone = RIDER_PHONE, sub = "e2e-rider-cod-sim"): string {
  const secret = process.env.E2E_SUPABASE_JWT_SECRET;
  if (!secret) throw new Error("E2E setup error: E2E_SUPABASE_JWT_SECRET is not set");
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ sub, phone, iat: now, exp: now + 3600 });
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

function requireGateway(): string {
  if (!GATEWAY) throw new Error("E2E setup error: E2E_GATEWAY_URL is not set (source e2e/artifacts/test-env.sh)");
  return GATEWAY;
}

interface Fixture {
  checkoutOrderId: string;
  deliveryOrderId: string;
  stopId: string;
}

function insertFixture(prefix: string, amountPaisa: number, riderId: string): Fixture {
  const checkoutOrderId = `${prefix}-co`;
  const deliveryOrderId = `${prefix}-dlv`;
  const stopId = `${prefix}-stop`;
  psql(`
    insert into checkout.orders (
      order_id, order_number, user_id, placed_at, status, total_paisa, vendor_store_ids, created_at,
      taxable_value_paisa, product_tax_paisa, platform_fee_paisa, platform_gst_paisa, delivery_fee_paisa,
      tcs_paisa, tds_paisa, total_charged_paisa, delivery_surge_paisa, delivery_surge_reason, payment_status,
      estimated_prep_mins, payment_mode, collected_amount_paisa, coupon_code, tip_paisa, route_provider,
      quote_hash, published_scope, cancellation_reason, pharmacist_name, pharmacist_reg_no,
      drug_schedule_flagged, discount_seller_paisa, discount_platform_paisa, rider_weather_bonus_paisa
    )
    select '${checkoutOrderId}', '#${checkoutOrderId}', user_id, now(), 'ACCEPTED', ${amountPaisa},
           vendor_store_ids, now(), 0, 0, 0, 0, 0, 0, 0, ${amountPaisa}, 0, 'weather_degraded', 'PAID',
           15, 'COD_CASH', 0, '', 0, 'h3_fallback', '', true, '', '', '', false, 0, 0, 0
      from checkout.orders limit 1
  `);
  psql(`
    insert into delivery.delivery_orders (
      order_id, customer_order_id, store_id, rider_id, status, payment_method, require_otp,
      payment_required, payment_received, collected_mode, collected_amount_paisa,
      cod_cash_collected_paisa, cod_upi_collected_paisa
    )
    select '${deliveryOrderId}', '${checkoutOrderId}', store_id, '${riderId}', 'ACCEPTED', 'COD', false,
           true, false, NULL, 0, 0, 0
      from delivery.delivery_orders limit 1
  `);
  psql(`
    insert into delivery.delivery_stops (
      stop_id, delivery_order_id, sequence, stop_type, status, label, address, customer_name, customer_phone
    ) values ('${stopId}', '${deliveryOrderId}', 2, 'DROP', 'PENDING', '', '', '', '')
  `);
  return { checkoutOrderId, deliveryOrderId, stopId };
}

function cleanup(prefix: string): void {
  psql(`
    delete from delivery.delivery_stops where stop_id like '${prefix}%';
    delete from delivery.delivery_orders where order_id like '${prefix}%';
    delete from checkout.orders where order_id like '${prefix}%';
    delete from delivery.delivery_boys where rider_id like '${prefix}%';
  `);
}

async function collect(
  request: import("@playwright/test").APIRequestContext,
  token: string,
  fixture: Fixture,
  mode: "CASH" | "UPI_QR",
  amountPaisa: number,
): Promise<void> {
  const res = await request.post(
    `${requireGateway()}/delivery/${fixture.deliveryOrderId}/stop/${fixture.stopId}/payment-received`,
    {
      headers: { Authorization: `Bearer ${token}` },
      data: { mode, amountPaisa },
    },
  );
  expect(res.status(), `payment-received ${mode}`).toBe(200);
}

test.describe("Delivery COD UPI/CASH stateful simulation", () => {
  test.setTimeout(90_000);

  test("UPI QR collection is tracked as COD_UPI and cash as COD_CASH with conserved buckets", async ({ request }) => {
    const gw = requireGateway();
    const prefix = `e2e-sim-${Date.now()}`;
    const riderId = `${prefix}-rider`;
    const phone = `+9199${String(Date.now()).slice(-8)}`;
    const token = riderToken(phone, `${prefix}-auth`);
    const auth = { Authorization: `Bearer ${token}` };

    psql(`
      insert into delivery.delivery_boys (rider_id, phone, full_name, state_code, hub_zone, status)
      values ('${riderId}', '${phone}', 'E2E Sim Rider', 'TN', 'zn_tn_try_lalgudi', 'ACTIVE')
    `);
    const beforeRes = await request.get(`${gw}/delivery/cod/summary`, { headers: auth });
    expect(beforeRes.status()).toBe(200);
    const before = await beforeRes.json();
    expect(before.riderId).toBe(riderId);
    expect(before.codCashCollectedPaisa).toBe(0);
    expect(before.codUpiCollectedPaisa).toBe(0);

    const upiAmount = 12345;
    const cashAmount = 6789;
    try {
      const upiFixture = insertFixture(`${prefix}-upi`, upiAmount, riderId);
      await collect(request, token, upiFixture, "UPI_QR", upiAmount);
      const upiRow = psql(
        `select collected_mode || '|' || collected_amount_paisa || '|' || cod_cash_collected_paisa || '|' || cod_upi_collected_paisa || '|' || payment_received || '|' || (select payment_mode::text from checkout.orders where order_id='${upiFixture.checkoutOrderId}') from delivery.delivery_orders where order_id='${upiFixture.deliveryOrderId}'`,
      );
      expect(upiRow).toBe(`UPI_QR|${upiAmount}|0|${upiAmount}|true|COD_UPI`);

      const cashFixture = insertFixture(`${prefix}-cash`, cashAmount, riderId);
      await collect(request, token, cashFixture, "CASH", cashAmount);
      const cashRow = psql(
        `select collected_mode || '|' || collected_amount_paisa || '|' || cod_cash_collected_paisa || '|' || cod_upi_collected_paisa || '|' || payment_received || '|' || (select payment_mode::text from checkout.orders where order_id='${cashFixture.checkoutOrderId}') from delivery.delivery_orders where order_id='${cashFixture.deliveryOrderId}'`,
      );
      expect(cashRow).toBe(`CASH|${cashAmount}|${cashAmount}|0|true|COD_CASH`);

      const afterRes = await request.get(`${gw}/delivery/cod/summary`, { headers: auth });
      expect(afterRes.status()).toBe(200);
      const after = await afterRes.json();
      expect(after.codUpiCollectedPaisa).toBe(upiAmount);
      expect(after.codCashCollectedPaisa).toBe(cashAmount);
      expect(after.heldPaisa).toBe(upiAmount + cashAmount);

      const conservation = psql(
        `select coalesce(sum(cod_cash_collected_paisa + cod_upi_collected_paisa), 0) = coalesce(sum(collected_amount_paisa), 0) from delivery.delivery_orders where rider_id='${riderId}'`,
      );
      expect(conservation).toBe("t");
    } finally {
      cleanup(prefix);
    }
  });

  test("rider UPI QR upload persists and can be cleared back", async ({ request }) => {
    const gw = requireGateway();
    const auth = { Authorization: `Bearer ${riderToken()}` };
    const original = psql(
      `select coalesce(upi_qr_url, '') || '|' || coalesce(upi_qr_asset_id, '') from delivery.delivery_boys where rider_id='${RIDER_ID}'`,
    );
    const qrUrl = "https://e2e.local/riders/e2e-rider-a-upi-qr.png";
    try {
      const put = await request.put(`${gw}/delivery/me/upi-qr`, { headers: auth, data: { url: qrUrl, assetId: "" } });
      expect(put.status()).toBe(200);
      const me = await (await request.get(`${gw}/delivery/me`, { headers: auth })).json();
      expect(me.upiQrUrl).toBe(qrUrl);
    } finally {
      const [url, assetId] = original.split("|");
      psql(
        `update delivery.delivery_boys set upi_qr_url='${url.replace(/'/g, "''")}', upi_qr_asset_id='${assetId.replace(/'/g, "''")}' where rider_id='${RIDER_ID}'`,
      );
    }
  });
});
