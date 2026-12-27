import { expect, test } from "@playwright/test";
import { GEOMETRY_VIEWPORTS, auditGeometry } from "../../helpers/geometryAudit";

const PORTAL = (process.env.E2E_PORTAL_URL ?? "http://127.0.0.1:3100").replace(/\/$/, "");

const ROUTES = [
  { route: "/admin/super/districts", filterKind: "label", filterName: "Search districts", filterValue: "TE1" },
  {
    route: "/admin/super/zones",
    filterKind: "placeholder",
    filterName: "District · Zone · Pincode · Area code",
    filterValue: "TE1 Central",
  },
  { route: "/admin/super/districts/TE1" },
] as const;

test("Ch1-01 admin routes pass geometry audit at all five viewports", async ({ browser }) => {
  test.setTimeout(300_000);

  const loginContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const loginPage = await loginContext.newPage();
  await loginPage.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await loginPage.locator("#email").fill(process.env.E2E_SA_EMAIL ?? "");
  await loginPage.locator("#password").fill(process.env.E2E_SA_PW ?? "");
  await loginPage.getByRole("button", { name: /^Sign in/i }).click();
  await loginPage.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 60_000 });
  const storageState = await loginContext.storageState();
  await loginContext.close();

  const context = await browser.newContext({ storageState, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const violations: string[] = [];

  for (const entry of ROUTES) {
    for (const vp of GEOMETRY_VIEWPORTS) {
      if ("optional" in vp && vp.optional) continue;
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`${PORTAL}${entry.route}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await expect(page).not.toHaveURL(/\/login/, { timeout: 30_000 });
      // The district/zone lists render ~770 seeded rows (3k+ interactive nodes) and the
      // geometry helper is quadratic over interactives, so narrow the list first; page chrome
      // and the story city's rows are still audited.
      if ("filterKind" in entry) {
        const input =
          entry.filterKind === "label"
            ? page.getByLabel(entry.filterName)
            : page.getByPlaceholder(entry.filterName);
        await input.fill(entry.filterValue);
      }
      await page.waitForTimeout(900);
      const result = await auditGeometry(page, {
        url: `${PORTAL}${entry.route}`,
        viewport: vp.name,
        theme: "light",
      });
      // eslint-disable-next-line no-console
      console.log(`GEOM ${entry.route} @ ${vp.name} issues=${result.issues.length}`);
      for (const issue of result.issues.slice(0, 40)) {
        violations.push(`${entry.route} [${vp.name}] ${issue.kind} ${issue.selector}: ${issue.detail}`);
      }
    }
  }

  await context.close();
  expect(violations, violations.slice(0, 40).join("\n")).toEqual([]);
});
