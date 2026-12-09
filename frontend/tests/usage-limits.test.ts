import { beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { openDatabase } from "../app/server/db/connection";
import { boardRepository, countAssistantRequest, LimitReached } from "../app/server/db/repository";
import { boardError } from "../app/server/board-http";
import { limitsFor } from "../app/server/db";
import { assistantDailyLimit, guestLimits, userLimits, type WorkspaceLimits } from "../app/limits";
import { insertUser } from "./seeded-database";

vi.mock("server-only", () => ({}));

let db: Database.Database;
beforeEach(() => { db = openDatabase(":memory:", true); insertUser(db, "owner"); });

const insert = {
  board: (id: string, cardId: string | null = null) => db.prepare("INSERT INTO boards (id, card_id, title, owner_id) VALUES (?, ?, ?, 'owner')").run(id, cardId, cardId ? null : id),
  list: (id: string, boardId: string) => db.prepare("INSERT INTO columns (id, board_id, name, color, lane, position) VALUES (?, ?, ?, '#6fd6a8', 0, 0)").run(id, boardId, id),
  card: (id: string, columnId: string, position = 0) => db.prepare("INSERT INTO cards (id, column_id, title, position) VALUES (?, ?, ?, ?)").run(id, columnId, id, position),
};
/** Top-level board "top" with list "l1", and `count` more boards in a chain: each owned by a card on the one before. */
function nested(count: number) {
  insert.board("top");
  insert.list("l1", "top");
  for (let level = 1; level <= count; level++) {
    insert.card(`k${level}`, `l${level}`);
    insert.board(`b${level + 1}`, `k${level}`);
    insert.list(`l${level + 1}`, `b${level + 1}`);
  }
}
const repository = (limits: WorkspaceLimits | null) => boardRepository(db, "owner", limits);
const tiers = [["guests", guestLimits, " Create an account for more."], ["users", userLimits, ""]] as const;

describe("usage limits (issue #96)", () => {
  it("applies none to admins, the guest limits to guests and the user limits to everyone else", () => {
    expect(limitsFor({ id: "a", role: "admin", isAnonymous: false })).toBeNull();
    expect(limitsFor({ id: "g", role: "user", isAnonymous: true })).toBe(guestLimits);
    expect(limitsFor({ id: "u", role: "user", isAnonymous: false })).toBe(userLimits);
    expect(limitsFor({ id: "u", role: null, isAnonymous: null })).toBe(userLimits);
  });

  it.each(tiers)("caps boards for %s, nested boards included", (_, limits, more) => {
    insert.board("top");
    insert.list("l", "top");
    for (let index = 2; index < limits.boards; index++) insert.board(`t${index}`);
    insert.card("c", "l");
    const saved = repository(limits).mutate(0, [{ type: "add-board", boardId: "last", title: "Last" }]);
    expect(saved.boards).toHaveLength(limits.boards);
    for (const action of [{ type: "add-board", boardId: "over", title: "Over" }, { type: "create-board", cardId: "c", boardId: "over" }]) {
      expect(() => repository(limits).mutate(1, [action])).toThrow(new LimitReached(`You can have up to ${limits.boards} boards, nested boards included.${more}`));
    }
  });

  it.each(tiers)("caps lists per board for %s", (_, limits, more) => {
    insert.board("top");
    insert.board("other");
    for (let index = 1; index < limits.listsPerBoard; index++) insert.list(`l${index}`, "top");
    const list = (id: string, boardId = "top") => ({ type: "create-list", listId: id, name: id, color: "#6fd6a8", lane: 0, boardId });
    repository(limits).mutate(0, [list("last")]);
    expect(() => repository(limits).mutate(1, [list("over")])).toThrow(new LimitReached(`A board can have up to ${limits.listsPerBoard} lists.${more}`));
    // The limit is per board.
    expect(repository(limits).mutate(1, [list("elsewhere", "other")]).revision).toBe(2);
  });

  it.each(tiers)("caps cards across the workspace for %s", (_, limits, more) => {
    insert.board("top");
    insert.list("a", "top");
    insert.board("other");
    insert.list("b", "other");
    for (let index = 1; index < limits.cards; index++) insert.card(`c${index}`, "a", index);
    const add = (id: string) => ({ type: "add", columnId: "b", card: { id, title: id, details: "" } });
    repository(limits).mutate(0, [add("last")]);
    expect(() => repository(limits).mutate(1, [add("over")])).toThrow(new LimitReached(`You can have up to ${limits.cards} cards across all your boards.${more}`));
  });

  it.each(tiers)("caps nesting depth for %s, counting the top-level board", (_, limits, more) => {
    nested(limits.depth - 2);
    insert.card("deep", `l${limits.depth - 1}`);
    insert.card("spare", "l1", 1);
    repository(limits).mutate(0, [{ type: "create-board", cardId: "deep", boardId: "last" }]);
    const error = new LimitReached(`Boards can be nested up to ${limits.depth} levels deep, counting the top-level board.${more}`);
    insert.list("inside", "last");
    insert.card("bottom", "inside");
    expect(() => repository(limits).mutate(1, [{ type: "create-board", cardId: "bottom", boardId: "over" }])).toThrow(error);
    // Moving a card that owns a board down a level deepens that board too.
    repository(limits).mutate(1, [{ type: "create-board", cardId: "spare", boardId: "spare-board" }]);
    expect(() => repository(limits).mutate(2, [{ type: "move", cardId: "spare", columnId: "inside" }])).toThrow(error);
  });

  it("rejects a batch that crosses a limit whole, leaving the board and revision unchanged", () => {
    insert.board("top");
    for (let index = 1; index < guestLimits.listsPerBoard; index++) insert.list(`l${index}`, "top");
    const before = repository(guestLimits).read("top");
    expect(() => repository(guestLimits).mutate(0, [
      { type: "rename", columnId: "l1", name: "Renamed" },
      { type: "create-list", listId: "last", name: "Last", color: "#6fd6a8", lane: 0 },
      { type: "create-list", listId: "over", name: "Over", color: "#6fd6a8", lane: 0 },
    ])).toThrow(LimitReached);
    expect(repository(guestLimits).read("top")).toEqual(before);
  });

  it("still edits and trims a workspace already over a limit, such as a guest's boards added to an account", () => {
    insert.board("top");
    for (let index = 0; index < guestLimits.listsPerBoard + 2; index++) insert.list(`l${index}`, "top");
    for (let index = 0; index < guestLimits.cards + 2; index++) insert.card(`c${index}`, "l0", index);
    for (let index = 1; index < guestLimits.boards + 2; index++) insert.board(`t${index}`);
    const saved = repository(guestLimits).mutate(0, [
      { type: "edit", cardId: "c0", title: "Edited" }, { type: "move", cardId: "c1", columnId: "l1" },
      { type: "delete", cardId: "c2" }, { type: "delete-list", columnId: "l11" }, { type: "delete-board", boardId: "t1" },
    ], "top");
    expect(saved.columns).toHaveLength(guestLimits.listsPerBoard + 1);
    expect(() => repository(guestLimits).mutate(1, [{ type: "add", columnId: "l1", card: { id: "more", title: "More", details: "" } }])).toThrow(LimitReached);
  });

  it("does not limit admins", () => {
    nested(guestLimits.depth);
    expect(repository(null).mutate(0, [{ type: "add-board", boardId: "extra", title: "Extra" }]).revision).toBe(1);
  });

  it("answers a reached limit with 403 and its message", async () => {
    const response = boardError(new LimitReached("You can have up to 5 boards."));
    expect([response.status, await response.json()]).toEqual([403, { error: "You can have up to 5 boards.", limit: true }]);
  });

  it("counts assistant requests per user and UTC day, up to the daily limit", () => {
    insertUser(db, "second");
    for (let index = 0; index < assistantDailyLimit; index++) expect(countAssistantRequest(db, "owner", "2026-12-09")).toBe(true);
    expect(countAssistantRequest(db, "owner", "2026-12-09")).toBe(false);
    expect(countAssistantRequest(db, "second", "2026-12-09")).toBe(true);
    expect(countAssistantRequest(db, "owner", "2026-12-10")).toBe(true);
    expect(db.prepare("SELECT requests FROM assistant_usage WHERE user_id = 'owner'").get()).toEqual({ requests: 1 });
  });
});
