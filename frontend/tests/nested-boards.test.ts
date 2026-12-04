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
import { initialBoard } from "../app/board-state";
import { legacyDatabase, registerAdmin } from "./legacy-database";
import { seededDatabase } from "./seeded-database";

// A signed-in user; tests/auth.test.ts covers the session check itself.
vi.mock("../app/server/auth", () => ({ requireUser: vi.fn(async () => ({ id: "user" })) }));
vi.mock("../app/server/db", () => ({ getBoardRepository: vi.fn() }));

let folder: string;
let db: Database.Database;
const count = (table: string) => (db.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count;
const list = (listId: string) => ({ type: "create-list", listId, name: listId, color: "#6fd6a8", lane: 0 });
const add = (columnId: string, id: string) => ({ type: "add", columnId, card: { id, title: id, details: "" } });

// main: c1 owns b1 > list l1: n1 owns b2 > list l2: n2. Ends at revision 3.
function nest() {
  const repo = boardRepository(db, "user");
  repo.mutate(0, [{ type: "create-board", cardId: "c1", boardId: "b1" }]);
  repo.mutate(1, [list("l1"), add("l1", "n1"), { type: "create-board", cardId: "n1", boardId: "b2" }], "b1");
  repo.mutate(2, [list("l2"), add("l2", "n2")], "b2");
  return repo;
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "kanban-nested-"));
  db = seededDatabase(join(folder, "board.sqlite"));
  vi.mocked(getBoardRepository).mockReturnValue(boardRepository(db, "user"));
});
afterEach(() => { if (db.open) db.close(); rmSync(folder, { recursive: true, force: true }); });

describe("nested boards (issue #76)", () => {
  it("migrates an existing database into top-level board main, keeping data, ids and revision", () => {
    db.close();
    const path = join(folder, "old.sqlite");
    legacyDatabase(path, 5, old => old.exec(`INSERT INTO board_state VALUES (1, 7);
      INSERT INTO columns (id, name, position, color, lane) VALUES ('todo', 'To do', 0, '#79bdf0', 1), ('later', 'Later', 1, '#c08cf0', 0);
      INSERT INTO cards (id, column_id, title, details, position, priority) VALUES ('x1', 'todo', 'First', 'Kept', 0, 'high'), ('x2', 'todo', 'Second', '', 1, NULL);`));
    registerAdmin(path);
    db = openDatabase(path, true);
    expect(boardRepository(db, "user").read()).toEqual({ revision: 7, columns: [
      { id: "todo", name: "To do", color: "#79bdf0", lane: 1, cards: [{ id: "x1", title: "First", details: "Kept", priority: "high" }, { id: "x2", title: "Second", details: "" }] },
      { id: "later", name: "Later", color: "#c08cf0", lane: 0, cards: [] },
    ], path: [{ boardId: "main", title: "Project board" }], boards: [{ id: "main", title: "Project board" }] });
    expect(db.prepare("SELECT id, card_id FROM boards").all()).toEqual([{ id: "main", card_id: null }]);
    expect(db.prepare("SELECT DISTINCT board_id FROM columns").all()).toEqual([{ board_id: "main" }]);
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(db.pragma("user_version", { simple: true })).toBe(10);
  });

  it("creates an empty board for a card, once, and reads it with its path", () => {
    const repo = boardRepository(db, "user");
    const saved = repo.mutate(0, [{ type: "create-board", cardId: "c1", boardId: "b1" }]);
    expect(saved.revision).toBe(1);
    expect(saved.columns[0].cards[0]).toEqual({ ...initialBoard[0].cards[0], boardId: "b1" });
    expect(saved.path).toEqual([{ boardId: "main", title: "Project board" }]);
    expect(repo.read("b1")).toEqual({ revision: 1, columns: [], boards: [{ id: "main", title: "Project board" }],
      path: [{ boardId: "main", title: "Project board" }, { boardId: "b1", cardId: "c1", title: initialBoard[0].cards[0].title }] });
    for (const action of [
      { type: "create-board", cardId: "c1", boardId: "other" },
      { type: "create-board", cardId: "c2", boardId: "b1" },
      { type: "create-board", cardId: "missing", boardId: "other" },
      { type: "create-board", cardId: "c2" },
    ]) expect(() => repo.mutate(1, [action])).toThrow();
    expect(count("boards")).toBe(2);
    expect(repo.read().revision).toBe(1);
    repo.mutate(1, [{ type: "set-priority", cardId: "c1", priority: "high" }]);
    expect(repo.mutate(2, [{ type: "set-priority", cardId: "c1", priority: null }]).columns[0].cards[0]).toEqual({ ...initialBoard[0].cards[0], boardId: "b1" });
  });

  it("saves lists and cards on a nested board with IDs unique across boards and deep paths", () => {
    const repo = nest();
    expect(repo.read("b2")).toEqual({ revision: 3, columns: [{ id: "l2", name: "l2", color: "#6fd6a8", lane: 0, cards: [{ id: "n2", title: "n2", details: "" }] }],
      boards: [{ id: "main", title: "Project board" }],
      path: [{ boardId: "main", title: "Project board" }, { boardId: "b1", cardId: "c1", title: initialBoard[0].cards[0].title }, { boardId: "b2", cardId: "n1", title: "n1" }] });
    expect(repo.read("b1").columns[0].cards).toEqual([{ id: "n1", title: "n1", details: "", boardId: "b2" }]);
    expect(() => repo.mutate(3, [add("l2", "c1")], "b2")).toThrow("card ID is already in use");
    expect(() => repo.mutate(3, [list("ideas")], "b2")).toThrow("list ID is already in use");
    expect(() => repo.mutate(3, [{ type: "edit", cardId: "missing", title: "Gone" }], "b2")).toThrow("no longer exists");
    // Renaming board b1 from inside it edits its owning card on the parent board and returns b1.
    const renamed = repo.mutate(3, [{ type: "edit", cardId: "c1", title: "Renamed" }, { type: "rename", columnId: "ideas", name: "Parent list" }], "b1");
    expect(renamed.revision).toBe(4);
    expect(renamed.columns.map(column => column.id)).toEqual(["l1"]);
    expect(renamed.path?.[1]).toEqual({ boardId: "b1", cardId: "c1", title: "Renamed" });
    expect(repo.read().columns[0]).toMatchObject({ name: "Parent list", cards: [{ id: "c1", title: "Renamed", boardId: "b1" }, { id: "c2" }, { id: "c3" }] });
    expect(repo.mutate(4, [list("l3")], "b2").columns.map(column => column.id)).toEqual(["l2", "l3"]);
  });

  it("deletes owned boards recursively with a card or a list, in the same transaction", () => {
    const repo = nest();
    repo.mutate(3, [{ type: "delete", cardId: "c1" }]);
    expect([count("boards"), count("columns"), count("cards")]).toEqual([1, 5, 11]);
    expect(() => repo.read("b1")).toThrow("no longer exists");
    expect(() => repo.read("b2")).toThrow("no longer exists");

    db.close(); rmSync(folder, { recursive: true, force: true });
    folder = mkdtempSync(join(tmpdir(), "kanban-nested-"));
    db = seededDatabase(join(folder, "board.sqlite"));
    nest().mutate(3, [{ type: "delete-list", columnId: "ideas" }]);
    expect([count("boards"), count("columns"), count("cards")]).toEqual([1, 4, 9]);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });

  it("moves a card owning a board up the tree, and deletes cards moved into a board the same batch deletes", () => {
    const repo = nest();
    const saved = repo.mutate(3, [{ type: "move", cardId: "n2", columnId: "planned", index: 0 }], "b2");
    expect(saved.columns).toEqual([{ id: "l2", name: "l2", color: "#6fd6a8", lane: 0, cards: [] }]);
    repo.mutate(4, [{ type: "move", cardId: "n1", columnId: "planned" }], "b1");
    const planned = repo.read().columns[1].cards;
    expect(planned.map(card => card.id)).toEqual(["n2", "c4", "c5", "n1"]);
    expect(planned[3].boardId).toBe("b2");
    expect(repo.read("b2").path).toEqual([{ boardId: "main", title: "Project board" }, { boardId: "b2", cardId: "n1", title: "n1" }]);
    repo.mutate(5, [{ type: "move", cardId: "c2", columnId: "l1" }, { type: "delete", cardId: "c1" }]);
    expect(() => repo.read("b1")).toThrow("no longer exists");
    expect(repo.read().columns[0].cards.map(card => card.id)).toEqual(["c3"]);
    expect([count("boards"), count("columns"), count("cards")]).toEqual([2, 6, 12]);
  });

  it("moves cards across boards with their own boards and rejects moves into their own subtree", () => {
    const repo = nest();
    expect(() => repo.mutate(3, [{ type: "move", cardId: "c1", columnId: "l1" }])).toThrow("its own board");
    expect(() => repo.mutate(3, [{ type: "move", cardId: "c1", columnId: "l2" }])).toThrow("its own board");
    expect(() => repo.mutate(3, [{ type: "move", cardId: "n1", columnId: "l2" }], "b1")).toThrow("its own board");
    expect(() => repo.mutate(3, [{ type: "move", cardId: "c2", columnId: "l2", index: 2 }])).toThrow("Invalid card position");
    expect(() => repo.mutate(3, [{ type: "move", cardId: "c2", columnId: "missing" }])).toThrow("column no longer exists");
    expect(() => repo.mutate(3, [{ type: "move", cardId: "missing", columnId: "l2" }])).toThrow("card no longer exists");
    expect(repo.read().revision).toBe(3);
    const saved = repo.mutate(3, [{ type: "move", cardId: "c2", columnId: "l2", index: 0 }, { type: "move", cardId: "c3", columnId: "l1" }, { type: "move", cardId: "c4", columnId: "l1", index: 0 }], "b2");
    expect(saved.columns[0].cards.map(card => card.id)).toEqual(["c2", "n2"]);
    expect(repo.read().columns.slice(0, 2).map(column => column.cards.map(card => card.id))).toEqual([["c1"], ["c5"]]);
    expect(repo.read("b2").columns[0].cards.map(card => card.id)).toEqual(["c2", "n2"]);
    expect(repo.read("b1").columns[0].cards.map(card => card.id)).toEqual(["c4", "n1", "c3"]);
    expect(db.prepare("SELECT id, position FROM cards WHERE column_id = 'l2' ORDER BY position").all()).toEqual([{ id: "c2", position: 0 }, { id: "n2", position: 1 }]);
  });

  it("uses one revision across boards, and the API takes a board id with 404 for unknown boards", async () => {
    nest();
    const request = (body: unknown, query = "") => new Request(`http://localhost/api/board/actions${query}`, { method: "POST", headers: { origin: "http://localhost" }, body: JSON.stringify(body) });
    expect((await POST(request({ revision: 3, actions: [add("l2", "fresh")] }, "?board=b2"))).status).toBe(200);
    expect((await POST(request({ revision: 3, actions: [{ type: "delete", cardId: "c2" }] }))).status).toBe(409);
    expect((await POST(request({ revision: 4, actions: [] }, "?board=missing"))).status).toBe(404);
    expect((await GET(new Request("http://localhost/api/board?board=missing"))).status).toBe(404);
    const nested = await (await GET(new Request("http://localhost/api/board?board=b2"))).json();
    expect(nested.columns[0].cards.map((card: { id: string }) => card.id)).toEqual(["n2", "fresh"]);
    expect(nested.revision).toBe(4);
    expect((await (await GET(new Request("http://localhost/api/board"))).json()).columns[0].cards[0].boardId).toBe("b1");
  });

  it("outlines every board for the assistant with paths, list names and card titles only (issue #78)", () => {
    const repo = nest();
    const { snapshot, workspace } = repo.assistantView("b2");
    expect(snapshot).toEqual(repo.read("b2"));
    expect(workspace.current).toBe("b2");
    expect(workspace.boards.map(board => [board.id, board.path, board.cardId])).toEqual([
      ["main", ["Project board"], undefined],
      ["b1", ["Project board", initialBoard[0].cards[0].title], "c1"],
      ["b2", ["Project board", initialBoard[0].cards[0].title, "n1"], "n1"],
    ]);
    expect(workspace.boards[0].columns[0].cards[0]).toEqual({ id: "c1", title: initialBoard[0].cards[0].title, boardId: "b1" });
    expect(workspace.boards[1].columns).toEqual([{ id: "l1", name: "l1", lane: 0, cards: [{ id: "n1", title: "n1", boardId: "b2" }] }]);
    expect(JSON.stringify(workspace)).not.toContain(initialBoard[0].cards[0].details);
    expect(repo.assistantView().workspace.current).toBe("main");
  });

  it("creates a board and its lists in one batch from another board, and rejects unknown boards (issue #78)", () => {
    const repo = boardRepository(db, "user");
    const saved = repo.mutate(0, [
      { type: "create-board", cardId: "c2", boardId: "fresh" },
      { ...list("guests"), boardId: "fresh" },
    ]);
    expect(saved.columns).toEqual(repo.read().columns);
    expect(repo.read("fresh").columns.map(column => column.id)).toEqual(["guests"]);
    expect(() => repo.mutate(saved.revision, [{ ...list("lost"), boardId: "missing" }])).toThrow("The target board no longer exists.");
    expect(repo.read().revision).toBe(saved.revision);
  });
});
