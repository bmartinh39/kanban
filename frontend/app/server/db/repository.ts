import type Database from "better-sqlite3";
import { applyWorkspaceCommands, parseCommands, type BoardSnapshot, type Workspace } from "../../board-commands";
import type { AssistantWorkspace, OutlineBoard, OutlineColumn } from "../../assistant-commands";
import type { Card, CardPriority, Column } from "../../board-state";

type CardRow = Omit<Card, "priority" | "boardId"> & { column_id: string; priority: CardPriority | null; board_id: string | null };
type OwnerRow = { cardId: string; title: string; parentId: string };

const topLevelTitle = "Project board";

export class BoardConflict extends Error {
  constructor() { super("The board changed in another tab. The latest board has been loaded. Review it and try again."); }
}

export class BoardNotFound extends Error {
  constructor() { super("This board no longer exists."); }
}

/**
 * Reads and saves one board at a time (issue #76). Every save is checked against, and bumps, the single
 * database-wide revision, so a save on any board makes other tabs reload. A save may change cards and lists on
 * any board and returns the board it names. Without an id, the first top-level board is used.
 */
export function boardRepository(db: Database.Database) {
  function boardId(id?: string): string {
    const row = (id === undefined
      ? db.prepare("SELECT id FROM boards WHERE card_id IS NULL ORDER BY rowid LIMIT 1").get()
      : db.prepare("SELECT id FROM boards WHERE id = ?").get(id)) as { id: string } | undefined;
    if (!row) throw new BoardNotFound();
    return row.id;
  }
  function columnsOf(id: string): Column[] {
    const columns = db.prepare("SELECT id, name, color, lane FROM columns WHERE board_id = ? ORDER BY position, id").all(id) as Omit<Column, "cards">[];
    const cards = db.prepare(`SELECT cards.id, column_id, title, details, priority, boards.id AS board_id FROM cards
      JOIN columns ON columns.id = cards.column_id LEFT JOIN boards ON boards.card_id = cards.id
      WHERE columns.board_id = ? ORDER BY cards.position, cards.id`).all(id) as CardRow[];
    return columns.map(column => ({
      ...column,
      cards: cards.filter(card => card.column_id === column.id).map(({ id, title, details, priority, board_id }) =>
        ({ id, title, details, ...(priority !== null && { priority }), ...(board_id !== null && { boardId: board_id }) })),
    }));
  }
  function read(id?: string): BoardSnapshot {
    const current = boardId(id);
    const { revision } = db.prepare("SELECT revision FROM board_state WHERE id = 1").get() as { revision: number };
    const owner = db.prepare(`SELECT cards.id AS cardId, cards.title, columns.board_id AS parentId FROM boards
      JOIN cards ON cards.id = boards.card_id JOIN columns ON columns.id = cards.column_id WHERE boards.id = ?`);
    const path: NonNullable<BoardSnapshot["path"]> = [];
    for (let at: string | undefined = current; at;) {
      const row = owner.get(at) as OwnerRow | undefined;
      path.unshift(row ? { boardId: at, title: row.title, cardId: row.cardId } : { boardId: at, title: topLevelTitle });
      at = row?.parentId;
    }
    const snapshot: BoardSnapshot = { revision, columns: columnsOf(current) };
    return path.length > 1 ? { ...snapshot, path } : snapshot;
  }
  function workspace(): Workspace {
    const boards = db.prepare("SELECT id, card_id AS cardId FROM boards ORDER BY rowid").all() as { id: string; cardId: string | null }[];
    return new Map(boards.map(board => [board.id, { cardId: board.cardId, columns: columnsOf(board.id) }]));
  }
  function write(before: Workspace, after: Workspace) {
    const cardsOf = (value: Workspace) => [...value.values()].flatMap(board => board.columns.flatMap(column =>
      column.cards.map((card, position) => [card.id, { ...card, columnId: column.id, position }] as const)));
    const previous = new Map(cardsOf(before));
    const remaining = new Set(cardsOf(after).map(([id]) => id));
    const previousColumns = new Set([...before.values()].flatMap(board => board.columns.map(column => column.id)));
    const insertBoard = db.prepare("INSERT INTO boards (id, card_id) VALUES (?, ?)");
    const insertColumn = db.prepare("INSERT INTO columns (id, board_id, name, color, lane, position) VALUES (?, ?, ?, ?, ?, ?)");
    const updateColumn = db.prepare("UPDATE columns SET name = ?, lane = ?, position = ? WHERE id = ?");
    const upsert = db.prepare(`INSERT INTO cards (id, column_id, title, details, position, priority) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET column_id = excluded.column_id, title = excluded.title,
      details = excluded.details, position = excluded.position, priority = excluded.priority`);
    // Boards are written in creation order, so a new board's card is saved before the board.
    for (const [id, board] of after) {
      if (!before.has(id)) insertBoard.run(id, board.cardId);
      board.columns.forEach((column, index) => {
        if (!previousColumns.has(column.id)) insertColumn.run(column.id, id, column.name, column.color, column.lane, index);
        else updateColumn.run(column.name, column.lane, index, column.id);
        column.cards.forEach((card, position) => {
          const old = previous.get(card.id);
          if (!old || old.columnId !== column.id || old.position !== position || old.title !== card.title ||
              old.details !== card.details || old.priority !== card.priority) {
            upsert.run(card.id, column.id, card.title, card.details, position, card.priority ?? null);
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
  }
  /**
   * Every board's lists and card titles for the assistant (issue #78), in three small queries: no details,
   * priorities or colors, so asking the assistant does not load the whole workspace (see #80).
   */
  function outline(id?: string): AssistantWorkspace {
    const current = boardId(id);
    const boards = db.prepare("SELECT id, card_id AS cardId FROM boards ORDER BY rowid").all() as { id: string; cardId: string | null }[];
    const columns = db.prepare("SELECT id, board_id AS boardId, name, lane FROM columns ORDER BY position, id").all() as (Omit<OutlineColumn, "cards"> & { boardId: string })[];
    const cards = db.prepare(`SELECT cards.id, cards.column_id AS columnId, cards.title, boards.id AS boardId FROM cards
      LEFT JOIN boards ON boards.card_id = cards.id ORDER BY cards.position, cards.id`).all() as { id: string; columnId: string; title: string; boardId: string | null }[];
    const cardsOf = new Map<string, OutlineColumn["cards"]>();
    const homeOfCard = new Map<string, { boardId: string; title: string }>();
    const boardOfColumn = new Map(columns.map(column => [column.id, column.boardId]));
    for (const card of cards) {
      cardsOf.set(card.columnId, [...cardsOf.get(card.columnId) ?? [], card.boardId ? { id: card.id, title: card.title, boardId: card.boardId } : { id: card.id, title: card.title }]);
      homeOfCard.set(card.id, { boardId: boardOfColumn.get(card.columnId)!, title: card.title });
    }
    const owner = new Map(boards.map(board => [board.id, board.cardId]));
    const pathOf = (board: string): string[] => {
      const cardId = owner.get(board);
      if (!cardId) return [topLevelTitle];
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
        const current = boardId(id);
        const { revision } = db.prepare("SELECT revision FROM board_state WHERE id = 1").get() as { revision: number };
        if (revision !== expectedRevision) throw new BoardConflict();
        const before = workspace();
        const after = applyWorkspaceCommands(before, current, actions);
        if (JSON.stringify([...after]) === JSON.stringify([...before])) return read(current);
        write(before, after);
        db.prepare("UPDATE board_state SET revision = revision + 1 WHERE id = 1").run();
        return read(current);
      }).immediate();
    },
  };
}
