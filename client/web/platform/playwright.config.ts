import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const dir = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(dir, "../../../e2e/package.json"));
const { defineConfig } = require("@playwright/test") as typeof import("@playwright/test");

// Prefer the production server when a build exists: the Turbopack dev server never fires
// DOMContentLoaded in headless Chromium on this host, while `next start` loads in under a second.
const hasBuild = fs.existsSync(path.join(dir, ".next", "BUILD_ID"));

export default defineConfig({
  testDir: path.join(dir, "e2e"),
  timeout: 45_000,
  retries: 0,
  use: {
    baseURL: "http://localhost:3111",
    trace: "retain-on-failure",
    // The bundled chromium_headless_shell hangs page.evaluate against this Next app's
    // renderer (Runtime.evaluate never resolves even for `1+1`); the installed Chrome
    // channel answers in milliseconds, so prefer it when present.
    ...(fs.existsSync("/opt/google/chrome/chrome")
      ? { channel: "chrome" as const, launchOptions: { args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"] } }
      : { launchOptions: { args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"] } }),
    // Opt-in for hosts where Chromium hangs resolving localhost to ::1 first.
    ...(process.env.PW_MAP_LOCALHOST
      ? { launchOptions: { args: ["--host-resolver-rules=MAP localhost 127.0.0.1"] } }
      : {}),
  },
  webServer: {
    command:
      "NEXT_PUBLIC_GATEWAY_URL=http://localhost:8080 npm run " +
      (hasBuild ? "start" : "dev") +
      " -- -p 3111",
    cwd: dir,
    url: "http://localhost:3111/login",
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
