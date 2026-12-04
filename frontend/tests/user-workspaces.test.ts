import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { openDatabase } from "../app/server/db/connection";
import { BoardNotFound, boardRepository } from "../app/server/db/repository";
import { getBoardRepository } from "../app/server/db";
import { requireUser } from "../app/server/auth";
import { GET } from "../app/api/board/route";
import { POST } from "../app/api/board/actions/route";
import { POST as askAssistant } from "../app/api/assistant/route";
import * as providers from "../app/server/assistant/providers";
import { initialBoard } from "../app/board-state";
import { insertBoard, legacyDatabase } from "./legacy-database";
import { insertUser, seededDatabase, testUser } from "./seeded-database";

vi.mock("../app/server/auth", () => ({ requireUser: vi.fn() }));
vi.mock("../app/server/db", () => ({ getBoardRepository: vi.fn() }));

let folder: string;
let db: Database.Database;
const signedInAs = (id: string) => vi.mocked(requireUser).mockResolvedValue({ id } as Awaited<ReturnType<typeof requireUser>>);
const count = (sql: string) => (db.prepare(`SELECT count(*) AS count FROM ${sql}`).get() as { count: number }).count;
const list = (listId: string, boardId?: string) => ({ type: "create-list", listId, name: listId, color: "#6fd6a8", lane: 0, ...(boardId && { boardId }) });
const add = (columnId: string, id: string) => ({ type: "add", columnId, card: { id, title: id, details: "" } });
const save = (body: unknown, board?: string) => POST(new Request(`http://localhost/api/board/actions${board ? `?board=${board}` : ""}`,
  { method: "POST", headers: { origin: "http://localhost" }, body: JSON.stringify(body) }));

// "user" owns the dummy board "main" with a nested board b1 on card c1; "other" owns "home" with list o1 and card o2.
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "kanban-users-"));
  db = seededDatabase(join(folder, "board.sqlite"));
  insertUser(db, "other");
  boardRepository(db, testUser).mutate(0, [{ type: "create-board", cardId: "c1", boardId: "b1" }]);
  boardRepository(db, "other").mutate(0, [{ type: "add-board", boardId: "home", title: "Home" }, list("o1", "home"), add("o1", "o2")]);
  vi.mocked(getBoardRepository).mockImplementation(userId => boardRepository(db, userId));
  signedInAs("other");
});
afterEach(() => { if (db.open) db.close(); rmSync(folder, { recursive: true, force: true }); vi.restoreAllMocks(); });

describe("a workspace per user (issue #92)", () => {
  it("never shows or changes another user's boards, lists or cards, whatever the command", async () => {
    const before = boardRepository(db, testUser).read("main");
    expect(await (await GET(new Request("http://localhost/api/board"))).json()).toMatchObject({ boards: [{ id: "home", title: "Home" }] });
    for (const id of ["main", "b1"]) {
      const response = await GET(new Request(`http://localhost/api/board?board=${id}`));
      expect([response.status, await response.json()]).toEqual([404, { error: "This board no longer exists." }]);
      expect((await save({ revision: 1, actions: [] }, id)).status).toBe(404);
    }
    for (const action of [
      { type: "edit", cardId: "c1", title: "Taken" }, { type: "delete", cardId: "c1" }, { type: "set-priority", cardId: "c1", priority: "high" },
      { type: "move", cardId: "c1", columnId: "o1" }, { type: "move", cardId: "o2", columnId: "ideas" }, { type: "create-board", cardId: "c2", boardId: "x" },
      { type: "rename", columnId: "ideas", name: "Taken" }, { type: "delete-list", columnId: "ideas" }, { type: "move-list", columnId: "ideas", lane: 1, index: 0 },
      add("ideas", "x"), list("x", "main"), { type: "rename-board", boardId: "main", title: "Taken" }, { type: "delete-board", boardId: "main" },
    ]) expect((await save({ revision: 1, actions: [action] })).status, action.type).toBe(400);
    // Ids are unique across the database: reusing one fails instead of taking the other user's row.
    for (const action of [add("o1", "c1"), list("ideas", "home"), { type: "add-board", boardId: "main", title: "Taken" }, { type: "create-board", cardId: "o2", boardId: "b1" }]) {
      const response = await save({ revision: 1, actions: [action] });
      expect([response.status, await response.json()], action.type).toEqual([400, { error: "An id in this request is already in use." }]);
    }
    expect(boardRepository(db, testUser).read("main")).toEqual(before);
    expect(boardRepository(db, "other").read().revision).toBe(1);
  });

  it("gives each user their own revision, so one user's saves never make another reload", async () => {
    const mine = boardRepository(db, testUser);
    const theirs = boardRepository(db, "other");
    expect([mine.read().revision, theirs.read().revision]).toEqual([1, 1]);
    mine.mutate(1, [{ type: "edit", cardId: "c1", title: "Mine" }]);
    mine.mutate(2, [{ type: "edit", cardId: "c1", title: "Mine again" }]);
    expect(theirs.mutate(1, [{ type: "edit", cardId: "o2", title: "Theirs" }]).revision).toBe(2);
    const stale = await save({ revision: 1, actions: [{ type: "edit", cardId: "o2", title: "Stale" }] });
    expect(stale.status).toBe(409);
    expect([mine.read().revision, theirs.read().revision]).toEqual([3, 2]);
  });

  it("outlines only the user's boards for the assistant, and answers 404 for another user's board", async () => {
    const outline = boardRepository(db, "other").assistantView().workspace;
    expect(outline).toEqual({ current: "home", boards: [{ id: "home", path: ["Home"], columns: [{ id: "o1", name: "o1", lane: 0, cards: [{ id: "o2", title: "o2" }] }] }] });
    expect(boardRepository(db, testUser).assistantView().workspace.boards.map(board => board.path)).toEqual([["Project board"], ["Project board", initialBoard[0].cards[0].title]]);
    const provider = vi.spyOn(providers, "createAssistantProvider");
    const response = await askAssistant(new Request("http://localhost/api/assistant?board=main", { method: "POST", headers: { origin: "http://localhost" },
      body: JSON.stringify({ revision: 1, messages: [{ role: "user", content: "Rename Ideas" }] }) }));
    expect(response.status).toBe(404);
    expect(provider).not.toHaveBeenCalled();
  });

  it("starts new users empty, never seeded, and deletes an account's boards with it", () => {
    insertUser(db, "new");
    expect(boardRepository(db, "new").read()).toEqual({ revision: 0, columns: [], boards: [] });
    expect(() => boardRepository(db, "new").read("main")).toThrow(BoardNotFound);
    db.close();
    db = openDatabase(join(folder, "board.sqlite"), true);
    expect(boardRepository(db, "new").read()).toEqual({ revision: 0, columns: [], boards: [] });
    db.prepare(`DELETE FROM "user" WHERE id = ?`).run(testUser);
    expect([count("boards"), count("columns"), count("cards"), count("workspaces")]).toEqual([1, 1, 1, 1]);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });

  it("creates a new database with no boards", () => {
    const fresh = openDatabase(join(folder, "fresh.sqlite"), true);
    try { expect(fresh.prepare("SELECT count(*) AS count FROM boards").get()).toEqual({ count: 0 }); } finally { fresh.close(); }
  });
});

describe("moving existing boards into workspaces (issue #92)", () => {
  const legacy = (name: string) => {
    const path = join(folder, name);
    legacyDatabase(path, 8, old => {
      insertBoard(old, [], 5);
      old.exec(`UPDATE boards SET title = 'Project board'`);
      old.exec(`INSERT INTO columns (id, board_id, name, position, color, lane) VALUES ('todo', 'main', 'To do', 0, '#79bdf0', 0)`);
    });
    return path;
  };

  it("gives existing boards and their revision to the first admin", () => {
    const path = legacy("admins.sqlite");
    const old = new Database(path);
    try {
      insertUser(old, "member");
      for (const [id, at] of [["late", "2026-02-01T00:00:00.000Z"], ["first", "2026-01-01T00:00:00.000Z"]]) {
        insertUser(old, id, "admin");
        old.prepare(`UPDATE "user" SET "createdAt" = ? WHERE id = ?`).run(at, id);
      }
    } finally { old.close(); }
    db.close();
    db = openDatabase(path, true);
    expect(boardRepository(db, "first").read()).toMatchObject({ revision: 5, boards: [{ id: "main", title: "Project board" }], columns: [{ id: "todo" }] });
    for (const id of ["late", "member"]) expect(boardRepository(db, id).read()).toEqual({ revision: 0, columns: [], boards: [] });
  });

  it("keeps boards unowned without an admin until npm run db:admin makes one", () => {
    const path = legacy("no-admin.sqlite");
    const old = new Database(path);
    try { insertUser(old, "member"); } finally { old.close(); }
    db.close();
    db = openDatabase(path, true);
    expect(count("boards WHERE owner_id IS NULL")).toBe(1);
    db.close();
    const output = execFileSync(process.execPath, ["--experimental-strip-types", "scripts/database.ts", "admin", "Member"], {
      cwd: process.cwd(), env: { ...process.env, DATABASE_PATH: path }, encoding: "utf8",
    });
    expect(output).toContain("The boards from before accounts are now theirs.");
    db = openDatabase(path, true);
    expect(boardRepository(db, "member").read()).toMatchObject({ revision: 0, boards: [{ id: "main" }], columns: [{ id: "todo" }] });
  });
});
