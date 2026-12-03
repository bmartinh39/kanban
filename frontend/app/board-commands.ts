import { boardReducer, cardPriorities, type BoardCommand, type Column } from "./board-state";
import { batchLimit, fieldCharacterLimit, idCharacterLimit, laneLimit } from "./limits";
import { isListColor } from "./list-colors";

/**
 * One board as saved. `path` holds the boards from its top-level board down to this one (issue #76); a nested
 * board's title is its owning card's title. `boards` lists every top-level board (issue #13). A workspace with
 * no boards reads as no `path` and no columns.
 */
export type BoardSnapshot = {
  columns: Column[];
  revision: number;
  path?: { boardId: string; title: string; cardId?: string }[];
  boards: TopLevelBoard[];
};
export type TopLevelBoard = { id: string; title: string };
/** Every saved board by id. `cardId` is the card that owns the board, or null for a top-level board, which has a `title`. */
export type Workspace = Map<string, { cardId: string | null; title?: string; columns: Column[] }>;

export class InvalidCommand extends Error {}

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.length <= fieldCharacterLimit;
const id = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= idCharacterLimit;
const validPriority = (value: unknown) => cardPriorities.some(priority => priority === value);
const count = (value: unknown, below = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < below;
export const validRevision = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

export function parseCommands(value: unknown): BoardCommand[] {
  if (!Array.isArray(value) || value.length > batchLimit) throw new InvalidCommand(`Send at most ${batchLimit} board actions.`);
  for (const action of value) {
    if (!record(action) || !validCommand(action)) throw new InvalidCommand("Invalid board action.");
  }
  return value as BoardCommand[];
}

function validCommand(action: Record<string, unknown>) {
  switch (action.type) {
    case "create-list": return id(action.listId) && text(action.name) && isListColor(action.color) && count(action.lane, laneLimit) &&
      (action.boardId === undefined || id(action.boardId));
    case "delete-list": return id(action.columnId);
    case "move-list": return id(action.columnId) && count(action.lane, laneLimit) && count(action.index);
    case "rename": return id(action.columnId) && text(action.name);
    case "delete": return id(action.cardId);
    case "create-board": return id(action.cardId) && id(action.boardId);
    case "add-board":
    case "rename-board": return id(action.boardId) && text(action.title);
    case "delete-board": return id(action.boardId);
    case "set-priority": return id(action.cardId) && (action.priority === null || validPriority(action.priority));
    case "add": {
      const card = action.card;
      return id(action.columnId) && record(card) && id(card.id) && text(card.title) && text(card.details) &&
        (card.priority === undefined || validPriority(card.priority));
    }
    case "edit":
      return id(action.cardId) && (action.title !== undefined || action.details !== undefined) &&
        (action.title === undefined || text(action.title)) && (action.details === undefined || text(action.details));
    case "move":
      return id(action.cardId) && id(action.columnId) &&
        (action.index === undefined || (Number.isSafeInteger(action.index) && (action.index as number) >= 0));
    default: return false;
  }
}

export function applyCommands(board: Column[], actions: BoardCommand[]): Column[] {
  return actions.reduce((current, action) => {
    if (action.type === "create-list" && current.some(column => column.id === action.listId || column.cards.some(card => card.id === action.listId))) throw new InvalidCommand("This list ID is already in use.");
    if ("columnId" in action && !current.some(column => column.id === action.columnId)) throw new InvalidCommand("The target column no longer exists.");
    if ("cardId" in action && !current.some(column => column.cards.some(card => card.id === action.cardId))) throw new InvalidCommand("The target card no longer exists.");
    if (action.type === "add" && current.some(column => column.id === action.card.id || column.cards.some(card => card.id === action.card.id))) throw new InvalidCommand("This card ID is already in use.");
    if ((action.type === "add" && !action.card.title.trim()) || (action.type === "edit" && action.title !== undefined && !action.title.trim()) ||
      ((action.type === "rename" || action.type === "create-list") && !action.name.trim())) throw new InvalidCommand("Titles and column names cannot be blank.");
    if (action.type === "move-list" && action.index > current.filter(column => column.lane === action.lane && column.id !== action.columnId).length) throw new InvalidCommand("Invalid list position.");
    if (action.type === "move" && action.index !== undefined) {
      const destination = current.find(column => column.id === action.columnId)!;
      const max = destination.cards.length - (destination.cards.some(card => card.id === action.cardId) ? 1 : 0);
      if (action.index > max) throw new InvalidCommand("Invalid card position.");
    }
    return boardReducer(current, action);
  }, board);
}

const allColumns = (workspace: Workspace) => [...workspace.values()].flatMap(board => board.columns);
const boardOfCard = (workspace: Workspace, cardId: string) =>
  [...workspace].find(([, board]) => board.columns.some(column => column.cards.some(card => card.id === cardId)))?.[0];

const boardOfColumn = (workspace: Workspace, columnId: string) =>
  [...workspace].find(([, board]) => board.columns.some(column => column.id === columnId))?.[0];

/**
 * Applies a batch to a whole workspace (issue #76). Card and list IDs are unique across all boards, so each command
 * applies on the board holding its card or list; a new list goes on board `boardId`. A card move may name a list on
 * another board. Boards owned by a deleted card or list are deleted with it, recursively.
 */
export function applyWorkspaceCommands(workspace: Workspace, boardId: string, actions: BoardCommand[]): Workspace {
  return actions.reduce((current, action) => {
    if (action.type === "add-board" || action.type === "rename-board" || action.type === "delete-board") return applyTopLevel(current, action);
    const columns = allColumns(current);
    const usedIds = new Set([...columns.map(column => column.id), ...columns.flatMap(column => column.cards.map(card => card.id))]);
    if (action.type === "add" && usedIds.has(action.card.id)) throw new InvalidCommand("This card ID is already in use.");
    if (action.type === "create-list" && usedIds.has(action.listId)) throw new InvalidCommand("This list ID is already in use.");
    // Unknown targets fall back to `boardId`, where applyCommands reports them.
    const home = (action.type === "create-list" ? action.boardId ?? boardId
      : "cardId" in action ? boardOfCard(current, action.cardId) : boardOfColumn(current, action.columnId)) ?? boardId;
    const board = current.get(home);
    if (!board) throw new InvalidCommand("The target board no longer exists.");
    if (action.type === "move" && !board.columns.some(column => column.id === action.columnId)) return moveAcrossBoards(current, home, action);
    const next = new Map(current).set(home, { ...board, columns: applyCommands(board.columns, [action]) });
    if (action.type === "create-board") {
      if ([...current.values()].some(item => item.cardId === action.cardId)) throw new InvalidCommand("This card already has a board.");
      if (current.has(action.boardId)) throw new InvalidCommand("This board ID is already in use.");
      next.set(action.boardId, { cardId: action.cardId, columns: [] });
    }
    return withoutOrphanBoards(next);
  }, workspace);
}

/** Top-level boards (issue #13). Nested boards take their card's title and go with their card instead. */
function applyTopLevel(workspace: Workspace, action: Extract<BoardCommand, { type: "add-board" | "rename-board" | "delete-board" }>): Workspace {
  if (action.type !== "delete-board" && !action.title.trim()) throw new InvalidCommand("Board titles cannot be blank.");
  if (action.type === "add-board") {
    if (workspace.has(action.boardId)) throw new InvalidCommand("This board ID is already in use.");
    return new Map(workspace).set(action.boardId, { cardId: null, title: action.title.trim(), columns: [] });
  }
  const board = workspace.get(action.boardId);
  if (!board) throw new InvalidCommand("The target board no longer exists.");
  if (board.cardId !== null) throw new InvalidCommand("Only top-level boards can be renamed or deleted this way.");
  const next = new Map(workspace);
  if (action.type === "rename-board") return next.set(action.boardId, { ...board, title: action.title.trim() });
  next.delete(action.boardId);
  return withoutOrphanBoards(next);
}

function moveAcrossBoards(workspace: Workspace, boardId: string, action: Extract<BoardCommand, { type: "move" }>): Workspace {
  const source = workspace.get(boardId)!;
  const card = source.columns.flatMap(column => column.cards).find(item => item.id === action.cardId);
  if (!card) throw new InvalidCommand("The target card no longer exists.");
  const targetId = boardOfColumn(workspace, action.columnId);
  if (!targetId) throw new InvalidCommand("The target column no longer exists.");
  const target = workspace.get(targetId)!;
  const destination = target.columns.find(column => column.id === action.columnId)!;
  if (action.index !== undefined && action.index > destination.cards.length) throw new InvalidCommand("Invalid card position.");
  // Walk up the owning cards from the destination board; meeting this card would make a cycle.
  for (let owner = target.cardId; owner; owner = workspace.get(boardOfCard(workspace, owner)!)!.cardId) {
    if (owner === card.id) throw new InvalidCommand("A card cannot move into its own board.");
  }
  const index = action.index ?? destination.cards.length;
  return new Map(workspace)
    .set(boardId, { ...source, columns: source.columns.map(column => ({ ...column, cards: column.cards.filter(item => item.id !== card.id) })) })
    .set(targetId, { ...target, columns: target.columns.map(column => column === destination
      ? { ...column, cards: [...column.cards.slice(0, index), card, ...column.cards.slice(index)] } : column) });
}

function withoutOrphanBoards(workspace: Workspace): Workspace {
  const cardIds = new Set(allColumns(workspace).flatMap(column => column.cards.map(card => card.id)));
  const orphans = [...workspace].filter(([, board]) => board.cardId !== null && !cardIds.has(board.cardId));
  if (!orphans.length) return workspace;
  const next = new Map(workspace);
  for (const [id] of orphans) next.delete(id);
  return withoutOrphanBoards(next);
}
