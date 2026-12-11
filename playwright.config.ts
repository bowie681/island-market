import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";

const port = 8790;
const externalOrigin = process.env.ISLAND_TEST_ORIGIN;
if (externalOrigin && new URL(externalOrigin).protocol !== "https:") throw Error("Use HTTPS for a published test table.");
const baseURL = externalOrigin ? new URL(externalOrigin).origin : `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./test",
  testMatch: "*.spec.ts",
  timeout: 360_000,
  expect: { timeout: 8_000 },
  workers: 1,
  reporter: "list",
  outputDir: externalOrigin ? "test-results/public" : "test-results/local",
  use: { baseURL, channel: "chrome", screenshot: "only-on-failure",
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }, reducedMotion: "reduce", trace: "retain-on-failure" },
  webServer: externalOrigin ? undefined : {
    command: `node node_modules/wrangler/bin/wrangler.js dev --local --ip 127.0.0.1 --port ${port} --persist-to "$ISLAND_E2E_STATE"`,
    cwd: process.env.ISLAND_TEST_RELEASE,
    url: baseURL,
    timeout: 30_000,
    reuseExistingServer: false,
    env: { WRANGLER_SEND_METRICS: "false", ISLAND_E2E_STATE: fileURLToPath(new URL("./.wrangler/e2e", import.meta.url)) },
  },
});
