import { defineConfig } from "@playwright/test";

// One E2E workspace for the monorepo. Specs that need the gateway read E2E_GATEWAY_URL and skip
// loudly when it is absent (see .opencode/skills/e2e-flow-verifier/SKILL.md rule 3); the
// landing-page-only spec runs wherever the landing page itself can start.
// Keep the landing dev server on its own port: the partner portal dev server already owns 3100,
// and reusing it here silently audits portal 404s as if they were landing routes.
const landingBaseURL = process.env.E2E_LANDING_URL || "http://127.0.0.1:3210";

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
  // The landing page's dev server is a Vite + TanStack Start + Nitro stack: on a cold CI runner it
  // has to build the SSR bundle before it answers, which takes minutes, and it must listen on the
  // same host the spec dials. Both are why this is explicit rather than Playwright's defaults.
  webServer: process.env.E2E_LANDING_URL
    ? undefined
    : {
        command:
          "npm --prefix ../client/web/landingpage run dev -- --host 127.0.0.1 --port 3210 --strictPort",
        url: landingBaseURL,
        reuseExistingServer: true,
        timeout: 300_000,
      },
});
