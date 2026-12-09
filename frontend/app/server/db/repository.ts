import type Database from "better-sqlite3";
import { applyWorkspaceCommands, InvalidCommand, parseCommands, type BoardSnapshot, type TopLevelBoard, type Workspace } from "../../board-commands";
import type { AssistantWorkspace, OutlineBoard, OutlineColumn } from "../../assistant-commands";
import { initialBoard, type Card, type CardPriority, type Column } from "../../board-state";
import { assistantDailyLimit, guestLimits, type WorkspaceLimits } from "../../limits";

type CardRow = Omit<Card, "priority" | "boardId"> & { column_id: string; priority: CardPriority | null; board_id: string | null };
/** A board and, for a nested board, the card that owns it and the board holding that card. */
type PathRow = { title: string | null; cardId: string | null; cardTitle: string | null; parentId: string | null };

export class BoardConflict extends Error {
  constructor() { super("The board changed in another tab. The latest board has been loaded. Review it and try again."); }
}

export class BoardNotFound extends Error {
  constructor() { super("This board no longer exists."); }
}

export class LimitReached extends Error {}

/** Lists on each board, cards, and each board's depth (a top-level board is 1). */
function measure(workspace: Workspace) {
  const boardOfCard = new Map([...workspace].flatMap(([id, board]) => board.columns.flatMap(column => column.cards.map(card => [card.id, id] as const))));
  const depth = (id: string): number => {
    const cardId = workspace.get(id)!.cardId;
    return cardId ? depth(boardOfCard.get(cardId)!) + 1 : 1;
  };
  const lists = new Map([...workspace].map(([id, board]) => [id, board.columns.length]));
  return { boards: workspace.size, cards: boardOfCard.size, lists, depth: Math.max(0, ...[...workspace.keys()].map(depth)) };
}

/**
 * Rejects a save that takes the workspace past a limit (issue #96). Only growth past a limit is refused, so a
 * workspace already over one, such as a guest's boards added to an account, can still be edited and trimmed.
 */
function checkLimits(before: Workspace, after: Workspace, limits: WorkspaceLimits) {
  const was = measure(before);
  const is = measure(after);
  const more = limits === guestLimits ? " Create an account for more." : "";
  if (is.boards > limits.boards && is.boards > was.boards) throw new LimitReached(`You can have up to ${limits.boards} boards, nested boards included.${more}`);
  if (is.cards > limits.cards && is.cards > was.cards) throw new LimitReached(`You can have up to ${limits.cards} cards across all your boards.${more}`);
  if ([...is.lists].some(([id, count]) => count > limits.listsPerBoard && count > (was.lists.get(id) ?? 0))) {
    throw new LimitReached(`A board can have up to ${limits.listsPerBoard} lists.${more}`);
  }
  if (is.depth > limits.depth && is.depth > was.depth) throw new LimitReached(`Boards can be nested up to ${limits.depth} levels deep, counting the top-level board.${more}`);
}

/**
 * Reads and saves one user's boards, one board at a time (issues #76, #92). Saves stay within `limits`, if any (#96). Every save is checked against, and
 * bumps, the user's revision, so a save on any of their boards makes their other tabs reload. A save may change
 * cards and lists on any of their boards and returns the board it names. Without an id, the user's first top-level
 * board is used, if any (issue #13). Another user's board is not found, like a deleted one.
 */
export function boardRepository(db: Database.Database, ownerId: string, limits: WorkspaceLimits | null = null) {
  function boardId(id?: string): string {
    const row = (id === undefined
      ? db.prepare("SELECT id FROM boards WHERE card_id IS NULL AND owner_id = ? ORDER BY rowid LIMIT 1").get(ownerId)
      : db.prepare("SELECT id FROM boards WHERE id = ? AND owner_id = ?").get(id, ownerId)) as { id: string } | undefined;
    if (!row) throw new BoardNotFound();
    return row.id;
  }
  const revision = () => (db.prepare("SELECT revision FROM workspaces WHERE user_id = ?").get(ownerId) as { revision: number } | undefined)?.revision ?? 0;
  function columnsOf(id: string): Column[] {
    const columns = db.prepare("SELECT id, name, color, lane FROM columns WHERE board_id = ? ORDER BY position, id").all(id) as Omit<Column, "cards">[];
    const cards = db.prepare(`SELECT cards.id, column_id, cards.title, details, priority, boards.id AS board_id FROM cards
      JOIN columns ON columns.id = cards.column_id LEFT JOIN boards ON boards.card_id = cards.id
      WHERE columns.board_id = ? ORDER BY cards.position, cards.id`).all(id) as CardRow[];
    return columns.map(column => ({
      ...column,
      cards: cards.filter(card => card.column_id === column.id).map(({ id, title, details, priority, board_id }) =>
        ({ id, title, details, ...(priority !== null && { priority }), ...(board_id !== null && { boardId: board_id }) })),
    }));
  }
  function read(id?: string): BoardSnapshot {
    const boards = db.prepare("SELECT id, title FROM boards WHERE card_id IS NULL AND owner_id = ? ORDER BY rowid").all(ownerId) as TopLevelBoard[];
    // Every top-level board may be deleted (issue #13); an empty workspace has no board to show.
    if (id === undefined && !boards.length) return { revision: revision(), columns: [], boards };
    const current = boardId(id);
    const row = db.prepare(`SELECT boards.title, cards.id AS cardId, cards.title AS cardTitle, columns.board_id AS parentId FROM boards
      LEFT JOIN cards ON cards.id = boards.card_id LEFT JOIN columns ON columns.id = cards.column_id WHERE boards.id = ?`);
    const path: NonNullable<BoardSnapshot["path"]> = [];
    for (let at: string | null = current; at;) {
      const board = row.get(at) as PathRow;
      path.unshift(board.cardId ? { boardId: at, title: board.cardTitle!, cardId: board.cardId } : { boardId: at, title: board.title! });
      at = board.parentId;
    }
    return { revision: revision(), columns: columnsOf(current), path, boards };
  }
  function workspace(): Workspace {
    const boards = db.prepare("SELECT id, card_id AS cardId, title FROM boards WHERE owner_id = ? ORDER BY rowid").all(ownerId) as { id: string; cardId: string | null; title: string | null }[];
    return new Map(boards.map(board => [board.id, { cardId: board.cardId, ...(board.title !== null && { title: board.title }), columns: columnsOf(board.id) }]));
  }
  function write(before: Workspace, after: Workspace) {
    const cardsOf = (value: Workspace) => [...value.values()].flatMap(board => board.columns.flatMap(column =>
      column.cards.map((card, position) => [card.id, { ...card, columnId: column.id, position }] as const)));
    const previous = new Map(cardsOf(before));
    const remaining = new Set(cardsOf(after).map(([id]) => id));
    const previousColumns = new Set([...before.values()].flatMap(board => board.columns.map(column => column.id)));
    const insertBoard = db.prepare("INSERT INTO boards (id, card_id, title, owner_id) VALUES (?, ?, ?, ?)");
    const renameBoard = db.prepare("UPDATE boards SET title = ? WHERE id = ?");
    const insertColumn = db.prepare("INSERT INTO columns (id, board_id, name, color, lane, position) VALUES (?, ?, ?, ?, ?, ?)");
    const updateColumn = db.prepare("UPDATE columns SET name = ?, lane = ?, position = ? WHERE id = ?");
    // New ids are plain inserts, so an id already used in another workspace fails instead of taking its row.
    const insertCard = db.prepare("INSERT INTO cards (id, column_id, title, details, position, priority) VALUES (?, ?, ?, ?, ?, ?)");
    const updateCard = db.prepare("UPDATE cards SET column_id = ?, title = ?, details = ?, position = ?, priority = ? WHERE id = ?");
    // Boards are written in creation order, so a new board's card is saved before the board.
    for (const [id, board] of after) {
      if (!before.has(id)) insertBoard.run(id, board.cardId, board.title ?? null, ownerId);
      else if (board.title !== before.get(id)!.title) renameBoard.run(board.title, id);
      board.columns.forEach((column, index) => {
        if (!previousColumns.has(column.id)) insertColumn.run(column.id, id, column.name, column.color, column.lane, index);
        else updateColumn.run(column.name, column.lane, index, column.id);
        column.cards.forEach((card, position) => {
          const old = previous.get(card.id);
          if (!old) insertCard.run(card.id, column.id, card.title, card.details, position, card.priority ?? null);
          else if (old.columnId !== column.id || old.position !== position || old.title !== card.title ||
              old.details !== card.details || old.priority !== card.priority) {
            updateCard.run(column.id, card.title, card.details, position, card.priority ?? null, card.id);
          }
        });
      });
    }
    // Only after moved cards are written: deleting a card or list cascades to the boards it owns, recursively.
    const removeCard = db.prepare("DELETE FROM cards WHERE id = ?");
    for (const id of previous.keys()) if (!remaining.has(id)) removeCard.run(id);
    const kept = new Set([...after.values()].flatMap(board => board.columns.map(column => column.id)));
    const removeColumn = db.prepare("DELETE FROM columns WHERE id = ?");
    for (const id of previousColumns) if (!kept.has(id)) removeColumn.run(id);
    // A deleted top-level board (issue #13); its lists, cards and nested boards are already gone.
    const removeBoard = db.prepare("DELETE FROM boards WHERE id = ?");
    for (const id of before.keys()) if (!after.has(id)) removeBoard.run(id);
  }
  /**
   * Every board's lists and card titles for the assistant (issue #78), the user's only (#92), in three small queries: no details,
   * priorities or colors, so asking the assistant does not load the whole workspace (see #80).
   */
  function outline(id?: string): AssistantWorkspace {
    const current = boardId(id);
    const boards = db.prepare("SELECT id, card_id AS cardId, title FROM boards WHERE owner_id = ? ORDER BY rowid").all(ownerId) as { id: string; cardId: string | null; title: string | null }[];
    const columns = db.prepare(`SELECT columns.id, board_id AS boardId, name, lane FROM columns JOIN boards ON boards.id = columns.board_id
      WHERE boards.owner_id = ? ORDER BY position, columns.id`).all(ownerId) as (Omit<OutlineColumn, "cards"> & { boardId: string })[];
    const cards = db.prepare(`SELECT cards.id, cards.column_id AS columnId, cards.title, owned.id AS boardId FROM cards
      JOIN columns ON columns.id = cards.column_id JOIN boards ON boards.id = columns.board_id
      LEFT JOIN boards AS owned ON owned.card_id = cards.id WHERE boards.owner_id = ? ORDER BY cards.position, cards.id`).all(ownerId) as { id: string; columnId: string; title: string; boardId: string | null }[];
    const cardsOf = new Map<string, OutlineColumn["cards"]>();
    const homeOfCard = new Map<string, { boardId: string; title: string }>();
    const boardOfColumn = new Map(columns.map(column => [column.id, column.boardId]));
    for (const card of cards) {
      cardsOf.set(card.columnId, [...cardsOf.get(card.columnId) ?? [], card.boardId ? { id: card.id, title: card.title, boardId: card.boardId } : { id: card.id, title: card.title }]);
      homeOfCard.set(card.id, { boardId: boardOfColumn.get(card.columnId)!, title: card.title });
    }
    const byId = new Map(boards.map(board => [board.id, board]));
    const pathOf = (id: string): string[] => {
      const board = byId.get(id)!;
      const cardId = board.cardId;
      if (!cardId) return [board.title!];
      const home = homeOfCard.get(cardId)!;
      return [...pathOf(home.boardId), home.title];
    };
    return { current, boards: boards.map((board): OutlineBoard => ({
      id: board.id, path: pathOf(board.id), ...(board.cardId && { cardId: board.cardId }),
      columns: columns.filter(column => column.boardId === board.id).map(({ id, name, lane }) => ({ id, name, lane, cards: cardsOf.get(id) ?? [] })),
    })) };
  }
  return {
    read: db.transaction(read),
    /** The board in view and the outline of every board, read together for the assistant (issue #78). */
    assistantView: db.transaction((id?: string) => ({ snapshot: read(id), workspace: outline(id) })),
    mutate(expectedRevision: number, value: unknown, id?: string): BoardSnapshot {
      const actions = parseCommands(value);
      return db.transaction(() => {
        if (id !== undefined) boardId(id);
        if (revision() !== expectedRevision) throw new BoardConflict();
        const before = workspace();
        // Without an id: the first top-level board, and after the batch whichever board is first then, so a
        // client deleting the board in view gets the next one back (issue #13).
        const current = id ?? [...before].find(([, board]) => board.cardId === null)?.[0] ?? "";
        const after = applyWorkspaceCommands(before, current, actions);
        if (JSON.stringify([...after]) === JSON.stringify([...before])) return read(id);
        if (limits) checkLimits(before, after, limits);
        try { write(before, after); } catch (error) {
          if (["SQLITE_CONSTRAINT_PRIMARYKEY", "SQLITE_CONSTRAINT_UNIQUE"].includes((error as { code?: string }).code!)) throw new InvalidCommand("An id in this request is already in use.");
          throw error;
        }
        db.prepare("INSERT INTO workspaces (user_id, revision) VALUES (?, 1) ON CONFLICT (user_id) DO UPDATE SET revision = revision + 1").run(ownerId);
        // Throws, rolling the batch back, if the batch deleted the board it names.
        return read(id);
      }).immediate();
    },
  };
}

/**
 * Counts one assistant request for a user today (UTC) and returns whether it is within the daily limit (issue #96).
 * Only today's count is kept: the first request of a new day starts it again.
 */
export function countAssistantRequest(db: Database.Database, userId: string, day = new Date().toISOString().slice(0, 10)): boolean {
  const { requests } = db.prepare(`INSERT INTO assistant_usage (user_id, day, requests) VALUES (?, ?, 1)
    ON CONFLICT (user_id) DO UPDATE SET requests = CASE WHEN day = excluded.day THEN requests + 1 ELSE 1 END, day = excluded.day
    RETURNING requests`).get(userId, day) as { requests: number };
  return requests <= assistantDailyLimit;
}

/**
 * Moves every board of one user to another (issue #94: a guest who registers keeps their boards), after the new
 * owner's boards. The new owner's revision changes, so their open tabs reload.
 */
export function moveWorkspace(db: Database.Database, fromId: string, toId: string) {
  db.transaction(() => {
    if (!db.prepare("UPDATE boards SET owner_id = ? WHERE owner_id = ?").run(toId, fromId).changes) return;
    db.prepare("INSERT INTO workspaces (user_id, revision) VALUES (?, 1) ON CONFLICT (user_id) DO UPDATE SET revision = revision + 1").run(toId);
  }).immediate();
}

/**
 * Gives a user the dummy "Project board" (issue #92): only the dev user gets it. New ids by default, so it never
 * collides with another workspace; tests keep the dummy data's own ids.
 */
export function addDummyBoard(db: Database.Database, ownerId: string, idOf: (id: string) => string = () => crypto.randomUUID()) {
  db.transaction(() => {
    const board = idOf("main");
    db.prepare("INSERT INTO boards (id, title, owner_id) VALUES (?, 'Project board', ?)").run(board, ownerId);
    const column = db.prepare("INSERT INTO columns (id, board_id, name, color, lane, position) VALUES (?, ?, ?, ?, ?, ?)");
    const card = db.prepare("INSERT INTO cards (id, column_id, title, details, position) VALUES (?, ?, ?, ?, ?)");
    initialBoard.forEach((item, position) => {
      const columnId = idOf(item.id);
      column.run(columnId, board, item.name, item.color, item.lane, position);
      item.cards.forEach((entry, order) => card.run(idOf(entry.id), columnId, entry.title, entry.details, order));
    });
  }).immediate();
}
