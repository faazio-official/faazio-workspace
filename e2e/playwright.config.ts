import { defineConfig } from "@playwright/test";

// One E2E workspace for the monorepo. Specs that need the gateway read E2E_GATEWAY_URL and skip
// loudly when it is absent (see .opencode/skills/e2e-flow-verifier/SKILL.md rule 3); the
// landing-page-only spec runs wherever the landing page itself can start.
const landingBaseURL = process.env.E2E_LANDING_URL || "http://127.0.0.1:3100";

export default defineConfig({
  testDir: "./tests",
  timeout: 60_000,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: landingBaseURL,
    trace: "retain-on-failure",
  },
  webServer: process.env.E2E_LANDING_URL
    ? undefined
    : {
        command: "npm --prefix ../client/web/landingpage run dev -- --port 3100 --strictPort",
        url: landingBaseURL,
        reuseExistingServer: true,
        timeout: 120_000,
      },
});
