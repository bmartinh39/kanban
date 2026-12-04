import { expect, test as setup } from "@playwright/test";
import { initialBoard } from "../app/board-state";

/**
 * Browser tests sign in through a saved session, not the form (issue #91): one account per test server. A new
 * account starts empty (issue #92), so the setup builds the dummy board through the same API the app uses.
 */
setup("registers the test account and saves its session", async ({ request }) => {
  const response = await request.post("/api/auth/sign-up/email", {
    data: { name: "tester", username: "tester", email: "tester@example.com", password: "playwright-password" },
  });
  expect(response.status()).toBe(200);
  // One save per list keeps each batch under the action limit.
  const batches = [[{ type: "add-board", boardId: "main", title: "Project board" }], ...initialBoard.map(({ id, name, color, lane, cards }) => [
    { type: "create-list", listId: id, name, color, lane, boardId: "main" },
    ...cards.map(({ id: cardId, title, details }) => ({ type: "add", columnId: id, card: { id: cardId, title, details } })),
  ])];
  for (const [revision, actions] of batches.entries()) {
    expect((await request.post("/api/board/actions", { data: { revision, actions } })).status()).toBe(200);
  }
  await request.storageState({ path: process.env.KANBAN_SESSION_FILE! });
});
