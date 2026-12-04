import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { openDatabase } from "../app/server/db/connection";
import { boardRepository } from "../app/server/db/repository";
import { getBoardRepository } from "../app/server/db";
import { GET } from "../app/api/board/route";
import { POST } from "../app/api/board/actions/route";
import { legacyDatabase, registerAdmin } from "./legacy-database";
import { seededDatabase } from "./seeded-database";

// A signed-in user; tests/auth.test.ts covers the session check itself.
vi.mock("../app/server/auth", () => ({ requireUser: vi.fn(async () => ({ id: "user" })) }));
vi.mock("../app/server/db", () => ({ getBoardRepository: vi.fn() }));

let folder: string;
let db: Database.Database;
const count = (table: string) => (db.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count;
const main = { id: "main", title: "Project board" };

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "kanban-workspace-"));
  db = seededDatabase(join(folder, "board.sqlite"));
  vi.mocked(getBoardRepository).mockReturnValue(boardRepository(db, "user"));
});
afterEach(() => { if (db.open) db.close(); rmSync(folder, { recursive: true, force: true }); });

describe("top-level boards (issue #13)", () => {
  it("titles the existing top-level board when migrating and leaves nested boards titled by their cards", () => {
    db.close();
    const path = join(folder, "old.sqlite");
    legacyDatabase(path, 6, old => old.exec(`INSERT INTO board_state VALUES (1, 4);
      INSERT INTO columns (id, board_id, name, position, color, lane) VALUES ('todo', 'main', 'To do', 0, '#79bdf0', 0);
      INSERT INTO cards (id, column_id, title, position) VALUES ('x1', 'todo', 'Trip', 0);
      INSERT INTO boards (id, card_id) VALUES ('trip', 'x1');`));
    registerAdmin(path);
    db = openDatabase(path, true);
    expect(db.prepare("SELECT id, title FROM boards ORDER BY rowid").all()).toEqual([{ id: "main", title: "Project board" }, { id: "trip", title: null }]);
    const repo = boardRepository(db, "user");
    expect(repo.read().revision).toBe(4);
    expect(repo.read("trip").path).toEqual([{ boardId: "main", title: "Project board" }, { boardId: "trip", title: "Trip", cardId: "x1" }]);
  });

  it("creates empty top-level boards with trimmed titles and lists them in creation order", () => {
    const repo = boardRepository(db, "user");
    const saved = repo.mutate(0, [{ type: "add-board", boardId: "home", title: "  Home  " }]);
    expect(saved.path).toEqual([{ boardId: "main", title: "Project board" }]);
    expect(saved.boards).toEqual([main, { id: "home", title: "Home" }]);
    expect(repo.read("home")).toEqual({ revision: 1, columns: [], path: [{ boardId: "home", title: "Home" }], boards: saved.boards });
    for (const action of [
      { type: "add-board", boardId: "home", title: "Again" },
      { type: "add-board", boardId: "other", title: " \t " },
      { type: "add-board", boardId: "other" },
      { type: "add-board", title: "No id" },
    ]) expect(() => repo.mutate(1, [action])).toThrow();
    expect(count("boards")).toBe(2);
    expect(repo.mutate(1, [{ type: "create-list", listId: "l1", name: "Chores", color: "#6fd6a8", lane: 0 }], "home").columns.map(column => column.id)).toEqual(["l1"]);
    expect(repo.assistantView("home").workspace.boards.map(board => board.path)).toEqual([["Project board"], ["Home"]]);
  });

  it("renames only top-level boards, and nested paths follow the new title", () => {
    const repo = boardRepository(db, "user");
    repo.mutate(0, [{ type: "create-board", cardId: "c1", boardId: "b1" }]);
    const renamed = repo.mutate(1, [{ type: "rename-board", boardId: "main", title: " Website " }]);
    expect(renamed.boards).toEqual([{ id: "main", title: "Website" }]);
    expect(repo.read("b1").path![0]).toEqual({ boardId: "main", title: "Website" });
    expect(() => repo.mutate(2, [{ type: "rename-board", boardId: "b1", title: "Nested" }])).toThrow("Only top-level boards");
    expect(() => repo.mutate(2, [{ type: "rename-board", boardId: "main", title: "  " }])).toThrow("cannot be blank");
    expect(() => repo.mutate(2, [{ type: "rename-board", boardId: "missing", title: "Gone" }])).toThrow("no longer exists");
    expect(repo.read().revision).toBe(2);
  });

  it("deletes a top-level board with its lists, cards and nested boards, and returns the first remaining board", () => {
    const repo = boardRepository(db, "user");
    repo.mutate(0, [{ type: "add-board", boardId: "home", title: "Home" }, { type: "create-board", cardId: "c1", boardId: "b1" }]);
    repo.mutate(1, [{ type: "create-list", listId: "l1", name: "Inside", color: "#6fd6a8", lane: 0 },
      { type: "add", columnId: "l1", card: { id: "n1", title: "Deep", details: "" } }, { type: "create-board", cardId: "n1", boardId: "b2" }], "b1");
    expect(() => repo.mutate(2, [{ type: "delete-board", boardId: "b1" }])).toThrow("Only top-level boards");
    // A batch that deletes the board it names is rolled back.
    expect(() => repo.mutate(2, [{ type: "delete-board", boardId: "main" }], "b1")).toThrow("no longer exists");
    expect(count("boards")).toBe(4);

    const saved = repo.mutate(2, [{ type: "delete-board", boardId: "main" }]);
    expect(saved).toEqual({ revision: 3, columns: [], path: [{ boardId: "home", title: "Home" }], boards: [{ id: "home", title: "Home" }] });
    expect([count("boards"), count("columns"), count("cards")]).toEqual([1, 0, 0]);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });

  it("keeps an empty workspace after every board is deleted, never reseeds it, and starts again with a new board", async () => {
    const repo = boardRepository(db, "user");
    expect(repo.mutate(0, [{ type: "delete-board", boardId: "main" }])).toEqual({ revision: 1, columns: [], boards: [] });
    db.close();
    db = openDatabase(join(folder, "board.sqlite"), true);
    vi.mocked(getBoardRepository).mockReturnValue(boardRepository(db, "user"));
    expect(await (await GET(new Request("http://localhost/api/board"))).json()).toEqual({ revision: 1, columns: [], boards: [] });
    expect([count("boards"), count("columns"), count("cards")]).toEqual([0, 0, 0]);
    expect(() => boardRepository(db, "user").assistantView()).toThrow("no longer exists");

    const request = (body: unknown) => new Request("http://localhost/api/board/actions", { method: "POST", headers: { origin: "http://localhost" }, body: JSON.stringify(body) });
    const list = { type: "create-list", listId: "l1", name: "Lost", color: "#6fd6a8", lane: 0 };
    expect((await POST(request({ revision: 1, actions: [list] }))).status).toBe(400);
    const fresh = await POST(request({ revision: 1, actions: [{ type: "add-board", boardId: "fresh", title: "Fresh start" }, { ...list, boardId: "fresh" }] }));
    expect(await fresh.json()).toEqual({ revision: 2, columns: [{ id: "l1", name: "Lost", color: "#6fd6a8", lane: 0, cards: [] }],
      path: [{ boardId: "fresh", title: "Fresh start" }], boards: [{ id: "fresh", title: "Fresh start" }] });
  });
});
