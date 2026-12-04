import { expect, test as setup } from "@playwright/test";

/** Browser tests sign in through a saved session, not the form (issue #91): one account per test server. */
setup("registers the test account and saves its session", async ({ request }) => {
  const response = await request.post("/api/auth/sign-up/email", {
    data: { name: "tester", username: "tester", email: "tester@example.com", password: "playwright-password" },
  });
  expect(response.status()).toBe(200);
  await request.storageState({ path: process.env.KANBAN_SESSION_FILE! });
});
