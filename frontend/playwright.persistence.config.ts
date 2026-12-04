import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionProjects, testServerEnv } from "./scripts/playwright-server";

const port = "3220";
const directory = mkdtempSync(join(tmpdir(), "kanban-browser-"));
const { setup, signedIn } = sessionProjects(directory);
export default defineConfig({
  testDir: "./e2e-persistence",
  fullyParallel: false,
  workers: 1,
  outputDir: "test-results/persistence",
  reporter: "list",
  use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure" },
  projects: [
    setup,
    { name: "chromium", dependencies: signedIn.dependencies, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 1000 }, storageState: signedIn.storageState } },
    { name: "firefox", dependencies: signedIn.dependencies, use: { ...devices["Desktop Firefox"], viewport: { width: 1440, height: 1000 }, storageState: signedIn.storageState } },
    { name: "mobile", dependencies: signedIn.dependencies, use: { ...devices["iPhone 13"], defaultBrowserType: "chromium", storageState: signedIn.storageState } },
  ],
  webServer: {
    command: `npm start -- --hostname 127.0.0.1 --port ${port}`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    // A production server needs its own secret; this one exists only for the test run.
    env: { DATABASE_PATH: join(directory, "board.sqlite"), BETTER_AUTH_SECRET: "persistence-test-secret-0f9a8b7c6d5e4f3a2b1c", ...testServerEnv(port) },
    timeout: 120_000,
  },
});
