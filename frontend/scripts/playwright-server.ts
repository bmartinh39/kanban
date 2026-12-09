import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Test servers clear live AI keys and dev auto sign-in, and accept auth requests on their own port. Google sign-in gets
 * placeholder credentials, so its button shows and a real client from .env.local is never used.
 */
export const testServerEnv = (port: string) => ({
  BETTER_AUTH_URL: `http://localhost:${port}`,
  DEV_AUTO_SIGN_IN: "",
  OPENAI_API_KEY: "",
  OPENROUTER_API_KEY: "",
  GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "test-secret",
});

/** The saved session of the account auth.setup.ts registers, kept with the temporary database. */
export function sessionProjects(directory: string) {
  // Workers inherit the runner's path.
  const storageState = process.env.KANBAN_SESSION_FILE ??= join(directory, "session.json");
  return { setup: { name: "setup", testDir: "./e2e", testMatch: /auth\.setup\.ts/ }, signedIn: { dependencies: ["setup"], storageState } };
}

export function createUiTestServer(port: string) {
  // Workers inherit the runner's directory instead of allocating their own.
  const directory = process.env.KANBAN_UI_DATABASE_DIRECTORY ?? mkdtempSync(join(tmpdir(), "kanban-ui-"));
  process.env.KANBAN_UI_DATABASE_DIRECTORY = directory;
  return {
    command: `npm run dev -- --hostname 127.0.0.1 --port ${port}`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    env: { KANBAN_UI_TEST: "1", DATABASE_PATH: join(directory, "board.sqlite"), ...testServerEnv(port) },
    timeout: 120000,
  };
}
