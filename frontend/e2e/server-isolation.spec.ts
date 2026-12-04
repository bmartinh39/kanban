import { test, expect } from "@playwright/test";
import Database from "better-sqlite3";
import { join } from "node:path";
import { initialBoard } from "../app/board-state";

// Use real requests here: ordinary UI tests intentionally intercept these APIs.
test("test server starts with its temporary database and cannot call live AI", async ({ request }) => {
  // The setup saved the dummy board one list at a time, after creating the board (issue #92).
  const revision = initialBoard.length + 1;
  const response = await request.get("/api/board");
  expect(response.ok()).toBe(true);
  expect(await response.json()).toEqual({ columns: initialBoard, revision, path: [{ boardId: "main", title: "Project board" }], boards: [{ id: "main", title: "Project board" }] });
  const database = new Database(join(process.env.KANBAN_UI_DATABASE_DIRECTORY!, "board.sqlite"), { readonly: true });
  try {
    // Other specs register their own accounts; this one reads the test account's rows.
    const tester = (database.prepare(`SELECT id FROM "user" WHERE username = 'tester'`).get() as { id: string }).id;
    expect(database.prepare("SELECT revision FROM workspaces WHERE user_id = ?").all(tester)).toEqual([{ revision }]);
    expect(database.prepare("SELECT COUNT(*) AS count FROM columns JOIN boards ON boards.id = board_id WHERE owner_id = ?").get(tester)).toEqual({ count: initialBoard.length });
  } finally { database.close(); }
  const assistant = await request.post("/api/assistant", {
    data: { revision, messages: [{ role: "user", content: "Create a test card." }] },
  });
  expect(assistant.status()).toBe(503);
  expect((await assistant.json()).error).toMatch(/key|configured/i);
});
