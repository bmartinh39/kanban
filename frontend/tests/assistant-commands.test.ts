import { describe, expect, it } from "vitest";
import { boundedHistory, modelOutline, parsePlan, prepareActions, workspaceOf, type AssistantOperation, type AssistantWorkspace, type ChatMessage } from "../app/assistant-commands";
import { chatHistoryByteLimit, chatHistoryLimit, chatMessageCharacterLimit, clip, utf8Bytes } from "../app/limits";
import { boardReducer, initialBoard } from "../app/board-state";

const operation = (fields: Partial<AssistantOperation>): AssistantOperation => ({
  type: "create", board: null, list: null, sourceBoard: null, sourceList: null, card: null, title: null, details: null, ...fields,
});

describe("assistant commands", () => {
  it("creates and renames lists while preserving existing IDs and cards", () => {
    const { actions, deletedLists } = prepareActions(workspaceOf(initialBoard), parsePlan({ message: "Done", operations: [
      operation({ type: "create-list", title: "  Review  " }),
      operation({ type: "rename-list", list: " ideas ", title: "  Backlog  " }),
    ] }));
    const result = actions.reduce(boardReducer, initialBoard);
    expect(result[0]).toEqual({ ...initialBoard[0], name: "Backlog" });
    // The assistant cannot choose colors; a sixth list takes the sixth swatch.
    expect(result.at(-1)).toEqual({ id: expect.any(String), name: "Review", color: "#6fd6a8", lane: 0, cards: [] });
    expect(deletedLists).toEqual([]);
  });
  it("reports the actual deleted lists and card counts after earlier moves in a mixed batch", () => {
    const { actions, deletedLists } = prepareActions(workspaceOf(initialBoard), { message: "Done", operations: [
      operation({ type: "move", card: initialBoard[0].cards[0].title, list: "Done" }),
      operation({ type: "delete-list", list: "Done" }),
      operation({ type: "delete-list", list: "Planned" }),
    ] });
    expect(deletedLists.map(column => [column.name, column.cards.length])).toEqual([["Done", 3], ["Planned", 2]]);
    const result = actions.reduce(boardReducer, initialBoard);
    expect(result).toHaveLength(3);
    expect(result.flatMap(column => column.cards)).toHaveLength(7);
    expect(initialBoard).toHaveLength(5);
  });
  it("can create on an empty board and propose deleting the final empty list", () => {
    const created = prepareActions(workspaceOf([]), { message: "Done", operations: [operation({ type: "create-list", title: "First" })] });
    const board = created.actions.reduce(boardReducer, []);
    const deletion = prepareActions(workspaceOf(board), { message: "Done", operations: [operation({ type: "delete-list", list: "First" })] });
    expect(deletion.deletedLists).toEqual(board.map(({ id, name }) => ({ id, name, cards: [] })));
    expect(deletion.actions.reduce(boardReducer, board)).toEqual([]);
  });
  it.each([
    [operation({ type: "create-list", title: " " })],
    [operation({ type: "create-list", title: "x".repeat(20001) })],
    [operation({ type: "rename-list", list: "Ideas", title: " " })],
    [operation({ type: "delete-list", list: "Missing" })],
    [operation({ type: "delete-list", list: "Ideas", card: "Anything" })],
    [operation({ type: "delete-list", list: "Ideas", title: "Anything" })],
    [operation({ type: "create-list", list: "Ideas", title: "New" })],
    [operation({ type: "rename-list", list: "Ideas", title: "New", details: "Unsupported" })],
    [operation({ type: "delete-list", list: "Ideas" }), operation({ type: "delete-list", list: "Ideas" })],
    [operation({ type: "delete-list", list: "Ideas" }), operation({ list: "Ideas", title: "Too late" })],
  ].map(operations => ({ operations })))("rejects invalid/conflicting list batches without changing the board: %j", ({ operations }) => {
    const before = structuredClone(initialBoard);
    expect(() => prepareActions(workspaceOf(initialBoard), { message: "Done", operations })).toThrow("No changes were made.");
    expect(initialBoard).toEqual(before);
  });
  it("rejects ambiguous list deletion", () => {
    const board = structuredClone(initialBoard);
    board[1].name = "Ideas";
    expect(() => prepareActions(workspaceOf(board), { message: "Done", operations: [operation({ type: "delete-list", list: "Ideas" })] })).toThrow("More than one list");
  });
  it("creates trimmed cards and edits/moves an existing ID without changing other content", () => {
    const plan = { message: "Done", operations: [
      operation({ list: " planned ", title: "  Launch  ", details: "  Context  " }),
      operation({ type: "edit", card: initialBoard[0].cards[0].title, title: "  New homepage  " }),
      operation({ type: "move", card: initialBoard[0].cards[0].title, list: "Done" }),
    ] };
    const { actions, message } = prepareActions(workspaceOf(initialBoard), parsePlan(plan));
    const result = actions.reduce(boardReducer, initialBoard);
    expect(result[1].cards.at(-1)).toMatchObject({ title: "Launch", details: "Context" });
    expect(result[4].cards.at(-1)).toEqual({ ...initialBoard[0].cards[0], title: "New homepage" });
    expect(result.flatMap(column => column.cards)).toHaveLength(13);
    expect(result.flatMap(column => column.cards).filter(card => card.id === "c1")).toHaveLength(1);
    expect(initialBoard[0].cards[0].title).toBe("Give the homepage a fresh start");
    expect(message).toContain('Created "Launch" in Planned.');
    expect(message).not.toBe("Done");
  });
  it("clears details while preserving ID/title, accepts title-only creation", () => {
    const { actions } = prepareActions(workspaceOf(initialBoard), { message: "", operations: [
      operation({ type: "edit", card: initialBoard[0].cards[0].title, details: "" }),
      operation({ list: "Ideas", title: "Just a title" }),
    ] });
    const result = actions.reduce(boardReducer, initialBoard);
    expect(result[0].cards[0]).toEqual({ ...initialBoard[0].cards[0], details: "" });
    expect(result[0].cards.at(-1)?.details).toBe("");
  });
  it.each([
    operation({ list: "Missing", title: "Task" }),
    operation({ list: "Ideas", title: "  " }),
    operation({ type: "move", card: "Missing", list: "Done" }),
    operation({ type: "move", card: initialBoard[0].cards[0].title, list: "Missing" }),
    operation({ type: "edit", card: initialBoard[0].cards[0].title }),
    operation({ type: "edit", card: initialBoard[0].cards[0].title, title: " " }),
    operation({ type: "edit", card: initialBoard[0].cards[0].title, sourceList: "Missing", details: "x" }),
  ])("rejects invalid targets or values atomically: %j", invalid => {
    const snapshot = structuredClone(initialBoard);
    expect(() => prepareActions(workspaceOf(initialBoard), { message: "", operations: [operation({ list: "Ideas", title: "Valid first" }), invalid] })).toThrow("No changes were made.");
    expect(initialBoard).toEqual(snapshot);
  });
  it("rejects ambiguous cards and resolves a specified source list", () => {
    const board = structuredClone(initialBoard);
    board[1].cards.push({ ...board[0].cards[0], id: "duplicate" });
    const move = operation({ type: "move", card: board[0].cards[0].title, list: "Done" });
    expect(() => prepareActions(workspaceOf(board), { message: "", operations: [move] })).toThrow("More than one card");
    expect(prepareActions(workspaceOf(board), { message: "", operations: [{ ...move, sourceList: "Ideas" }] }).actions[0]).toMatchObject({ cardId: "c1" });
    board[1].name = "Ideas";
    expect(() => prepareActions(workspaceOf(board), { message: "", operations: [operation({ list: "Ideas", title: "Task" })] })).toThrow("More than one list");
  });
  it("returns clarification without changes", () => {
    expect(prepareActions(workspaceOf(initialBoard), { message: "Which card?", operations: [] })).toEqual({ actions: [], message: "Which card?", deletedLists: [] });
  });
  it.each([null, {}, { message: "", operations: [] }, { message: "x", operations: [{}] },
    { message: "x", operations: [operation({ type: "delete" as "edit" })] },
    { message: "x", operations: [{ ...operation({}), type: ["create-list"] }] },
    { message: "x", operations: [{ ...operation({}), title: 42 }] },
    { message: "x", operations: Array(21).fill(operation({})) },
  ])("rejects malformed or unsupported plans: %j", value => {
    expect(() => parsePlan(value)).toThrow("invalid");
  });
});

describe("bounded chat history (issue #16)", () => {
  const user = (content: string): ChatMessage => ({ role: "user", content });
  const assistant = (content: string): ChatMessage => ({ role: "assistant", content });
  it("clips a long clarification so the follow-up request stays valid", () => {
    const history = boundedHistory([user("Move it"), assistant("Which card? ".repeat(800)), user("The first one")]);
    expect(history.map(message => message.role)).toEqual(["user", "assistant", "user"]);
    expect(history[1].content.length).toBe(chatMessageCharacterLimit);
    expect(history[1].content.endsWith("…")).toBe(true);
    expect(history[2].content).toBe("The first one");
  });
  it("keeps the newest messages within the count window and starts with the user", () => {
    const conversation = Array.from({ length: 31 }, (_, index) => index % 2 ? assistant(`a${index}`) : user(`u${index}`));
    const history = boundedHistory(conversation);
    expect(history.length).toBeLessThanOrEqual(chatHistoryLimit);
    expect(history[0].role).toBe("user");
    expect(history.at(-1)).toEqual(user("u30"));
  });
  it("respects the UTF-8 byte budget for multibyte content", () => {
    const conversation = Array.from({ length: 19 }, (_, index) => index % 2 ? assistant("€".repeat(3_999)) : user("€".repeat(3_999)));
    const history = boundedHistory(conversation);
    expect(utf8Bytes(history.map(message => message.content).join(""))).toBeLessThanOrEqual(chatHistoryByteLimit);
    expect(history.length).toBeGreaterThan(1);
    expect(history[0].role).toBe("user");
    expect(history.at(-1)!.role).toBe("user");
  });
  it("never splits a surrogate pair when clipping", () => {
    const clipped = clip("a" + "😀".repeat(10), 4);
    expect(clipped).toBe("a😀…");
    expect(new TextDecoder().decode(new TextEncoder().encode(clipped))).toBe(clipped);
  });
  it("keeps outcome messages concise for very long card titles", () => {
    const title = "Long title ".repeat(1_800);
    const { message } = prepareActions(workspaceOf(initialBoard), { message: "", operations: [operation({ list: "Ideas", title })] });
    expect(message.length).toBeLessThan(200);
    expect(boundedHistory([user("Create it"), assistant(message), user("Thanks")])[1].content).toBe(message);
  });
});

describe("assistant across boards (issue #78)", () => {
  // Project board: Ideas has "Wedding" (owns b1). Wedding: Music has "Band" (owns b2), Food is empty.
  // Band: Setlist. A second board titled "Music" sits under "Give the homepage a fresh start" (owns b3).
  const workspace = (current = "main"): AssistantWorkspace => ({ current, boards: [
    { id: "main", path: ["Project board"], columns: [
      { id: "ideas", name: "Ideas", lane: 0, cards: [{ id: "w", title: "Wedding", boardId: "b1" }, { id: "h", title: "Give the homepage a fresh start", boardId: "b3" }, { id: "x", title: "Plain" }] },
      { id: "done", name: "Done", lane: 1, cards: [] },
    ] },
    { id: "b1", path: ["Project board", "Wedding"], cardId: "w", columns: [
      { id: "music", name: "Music", lane: 0, cards: [{ id: "band", title: "Band", boardId: "b2" }] },
      { id: "food", name: "Food", lane: 1, cards: [] },
    ] },
    { id: "b2", path: ["Project board", "Wedding", "Band"], cardId: "band", columns: [{ id: "setlist", name: "Setlist", lane: 0, cards: [] }] },
    { id: "b3", path: ["Project board", "Give the homepage a fresh start"], cardId: "h", columns: [{ id: "m2", name: "Ideas", lane: 0, cards: [{ id: "music-card", title: "Music" }] }] },
  ] });
  const plan = (...operations: AssistantOperation[]) => ({ message: "Done", operations });

  it("creates and edits cards on another board named by title or by path", () => {
    const { actions, message } = prepareActions(workspace(), plan(
      operation({ board: "wedding", list: "Food", title: "Cake" }),
      operation({ type: "edit", sourceBoard: "Project board > Wedding", card: "Band", title: "Live band" }),
    ));
    expect(actions).toEqual([
      { type: "add", columnId: "food", card: { id: expect.any(String), title: "Cake", details: "" } },
      { type: "edit", cardId: "band", title: "Live band", details: undefined },
    ]);
    expect(message).toBe('Created "Cake" in Food on "Wedding".\nUpdated "Live band" on "Wedding".');
  });
  it("moves cards between boards in both directions", () => {
    const { actions } = prepareActions(workspace("b1"), plan(
      operation({ type: "move", card: "Band", board: "Project board", list: "Done" }),
      operation({ type: "move", sourceBoard: "Project board", card: "Plain", list: "Food" }),
    ));
    expect(actions).toEqual([{ type: "move", cardId: "band", columnId: "done" }, { type: "move", cardId: "x", columnId: "food" }]);
  });
  it("never moves a card into its own board or one inside it", () => {
    for (const [board, list] of [["Wedding", "Music"], ["Band", "Setlist"]]) {
      expect(() => prepareActions(workspace(), plan(operation({ type: "move", card: "Wedding", board, list }))))
        .toThrow("A card cannot move into its own board. No changes were made.");
    }
  });
  it("asks for a path when board names are ambiguous or unknown", () => {
    // "Music" is both a list on Wedding and nothing as a board; "Wedding" and a path both resolve.
    expect(() => prepareActions(workspace(), plan(operation({ board: "Honeymoon", list: "Food", title: "Flights" })))).toThrow('Board "Honeymoon" was not found');
    const twins = workspace();
    twins.boards.push({ id: "b4", path: ["Project board", "Plain", "Wedding"], cardId: "y", columns: [] });
    expect(() => prepareActions(twins, plan(operation({ board: "Wedding", list: "Food", title: "Cake" })))).toThrow("More than one board is named");
    expect(prepareActions(twins, plan(operation({ board: "Project board > Wedding", list: "Food", title: "Cake" }))).actions[0]).toMatchObject({ columnId: "food" });
    expect(() => prepareActions(workspace(), plan(operation({ board: "Wedding", list: "Drinks", title: "Wine" })))).toThrow('List "Drinks" was not found on "Wedding"');
  });
  it("gives a card a board and creates lists on it in the same batch", () => {
    const { actions, message } = prepareActions(workspace(), plan(
      operation({ type: "create-board", card: "Plain" }),
      operation({ type: "create-list", board: "Plain", title: "Guests" }),
      operation({ type: "create-list", board: "Plain", title: "Venue" }),
    ), 2);
    const boardId = (actions[0] as { boardId: string }).boardId;
    expect(actions).toEqual([
      { type: "create-board", cardId: "x", boardId },
      { type: "create-list", listId: expect.any(String), name: "Guests", color: "#b0b9c8", lane: 0, boardId },
      { type: "create-list", listId: expect.any(String), name: "Venue", color: "#79bdf0", lane: 1, boardId },
    ]);
    expect(message).toBe('Created a board for "Plain".\nCreated list "Guests" on "Plain".\nCreated list "Venue" on "Plain".');
    expect(() => prepareActions(workspace(), plan(operation({ type: "create-board", card: "Wedding" })))).toThrow('"Wedding" already has a board.');
  });
  it("builds a board, a list on it and a card in that list in one request", () => {
    const { actions, message } = prepareActions(workspace(), plan(
      operation({ type: "create-board", card: "Plain" }),
      operation({ type: "create-list", board: "Plain", title: "Drafts" }),
      operation({ board: "Plain", list: "drafts", title: "Subject line" }),
      operation({ list: "Done", title: "Ship it" }),
    ));
    const boardId = (actions[0] as { boardId: string }).boardId;
    const listId = (actions[1] as { listId: string }).listId;
    expect(actions.slice(1, 3)).toEqual([
      { type: "create-list", listId, name: "Drafts", color: "#b0b9c8", lane: 0, boardId },
      { type: "add", columnId: listId, card: { id: expect.any(String), title: "Subject line", details: "" } },
    ]);
    expect(message).toBe('Created a board for "Plain".\nCreated list "Drafts" on "Plain".\nCreated "Subject line" in Drafts on "Plain".\nCreated "Ship it" in Done.');
  });
  it("explains a card operation that names no card instead of reporting an empty title", () => {
    for (const type of ["edit", "move", "create-board"] as const) {
      expect(() => prepareActions(workspace(), plan(operation({ type, card: type === "move" ? null : " ", list: "Done" }))))
        .toThrow("The assistant did not say which card to change. Try again, naming the card. No changes were made.");
    }
  });
  it("names the board and nested boards of lists deleted elsewhere for the confirmation", () => {
    const { actions, deletedLists } = prepareActions(workspace(), plan(operation({ type: "delete-list", board: "Wedding", list: "Music" })));
    expect(actions).toEqual([{ type: "delete-list", columnId: "music" }]);
    expect(deletedLists).toEqual([{ id: "music", name: "Music", board: "Project board > Wedding", cards: [{ title: "Band", boardId: "b2" }] }]);
  });
  it("shows the model board paths, list names and card titles only", () => {
    expect(modelOutline(workspace("b2"))).toEqual([
      { board: "Project board", lists: [{ name: "Ideas", cards: ["Wedding", "Give the homepage a fresh start", "Plain"] }, { name: "Done", cards: [] }] },
      { board: "Project board > Wedding", lists: [{ name: "Music", cards: ["Band"] }, { name: "Food", cards: [] }] },
      { board: "Project board > Wedding > Band", current: true, lists: [{ name: "Setlist", cards: [] }] },
      { board: "Project board > Give the homepage a fresh start", lists: [{ name: "Ideas", cards: ["Music"] }] },
    ]);
  });
});
