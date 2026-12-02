import type { BoardCommand, Column } from "./board-state";
import { applyWorkspaceCommands, InvalidCommand, parseCommands, type Workspace } from "./board-commands";
import { nextListColor } from "./list-colors";
import { shortestLane } from "./board-lanes";
import { batchLimit, chatHistoryByteLimit, chatHistoryLimit, chatMessageCharacterLimit, clip, nameDisplayLimit, utf8Bytes } from "./limits";

export type ChatMessage = { role: "user" | "assistant"; content: string };
export const operationTypes = ["create", "edit", "move", "create-board", "create-list", "rename-list", "delete-list"] as const;
const listOperationTypes: readonly string[] = ["create-list", "rename-list", "delete-list"] satisfies AssistantOperation["type"][];
/** `board` holds `list`; `sourceBoard` holds the card or `sourceList`. Null means the board in view (issue #78). */
export type AssistantOperation = {
  type: typeof operationTypes[number];
  board: string | null;
  list: string | null;
  sourceBoard: string | null;
  sourceList: string | null;
  card: string | null;
  title: string | null;
  details: string | null;
};
const operationFields = ["board", "list", "sourceBoard", "sourceList", "card", "title", "details"] as const;
export type AssistantPlan = { message: string; operations: AssistantOperation[] };

/**
 * Every board the assistant can target (issue #78): titles and ids only, from one small query. `path` holds the
 * titles from the top-level board down to this one; `cardId` is the card that owns a nested board.
 */
export type OutlineCard = { id: string; title: string; boardId?: string };
export type OutlineColumn = { id: string; name: string; lane: number; cards: OutlineCard[] };
export type OutlineBoard = { id: string; path: string[]; cardId?: string; columns: OutlineColumn[] };
/** `current` is the board in view. */
export type AssistantWorkspace = { current: string; boards: OutlineBoard[] };

/** A one-board outline, for the default board and tests. */
export const workspaceOf = (columns: Column[], id = "main"): AssistantWorkspace => ({ current: id, boards: [{ id, path: ["Project board"],
  columns: columns.map(({ id, name, lane, cards }) => ({ id, name, lane, cards: cards.map(({ id, title, boardId }) => boardId ? { id, title, boardId } : { id, title }) })) }] });

/** What the model sees of the tree: board paths, list names and card titles, never ids. */
export const modelOutline = ({ current, boards }: AssistantWorkspace) => boards.map(board => ({
  board: board.path.join(" > "), ...(board.id === current && { current: true }),
  lists: board.columns.map(column => ({ name: column.name, cards: column.cards.map(card => card.title) })),
}));

const nullableString = { type: ["string", "null"] };
export const planSchema = {
  type: "object",
  additionalProperties: false,
  required: ["message", "operations"],
  properties: {
    message: { type: "string" },
    operations: { type: "array", items: {
      type: "object", additionalProperties: false,
      required: ["type", ...operationFields],
      properties: { type: { type: "string", enum: operationTypes }, ...Object.fromEntries(operationFields.map(field => [field, nullableString])) },
    } },
  },
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parsePlan(value: unknown): AssistantPlan {
  if (!isRecord(value) || typeof value.message !== "string" || !value.message.trim() ||
    !Array.isArray(value.operations) || value.operations.length > batchLimit) {
    throw new Error("The assistant returned an invalid response. No changes were made.");
  }
  const operations = value.operations.map(operation => {
    if (!isRecord(operation) || typeof operation.type !== "string" || !(operationTypes as readonly string[]).includes(operation.type) ||
      !operationFields.every(key => operation[key] === null || typeof operation[key] === "string" ||
        // Plans from before issue #78 have no board fields; they mean the board in view.
        ((key === "board" || key === "sourceBoard") && operation[key] === undefined))) {
      throw new Error("The assistant returned an invalid action. No changes were made.");
    }
    return { ...operation, board: operation.board ?? null, sourceBoard: operation.sourceBoard ?? null } as AssistantOperation;
  });
  return { message: value.message, operations };
}

const normalized = (value: string) => value.trim().toLowerCase();
// Outcome messages quote names briefly so they stay valid chat history.
const quoted = (name: string) => `"${clip(name, nameDisplayLimit)}"`;

/** Recent messages for the provider: each clipped, newest kept, within the count and UTF-8 byte budgets. */
export function boundedHistory(messages: ChatMessage[]): ChatMessage[] {
  const history: ChatMessage[] = [];
  let bytes = 0;
  for (const message of messages.slice(-chatHistoryLimit).reverse()) {
    const content = clip(message.content.trim(), chatMessageCharacterLimit);
    bytes += utf8Bytes(content);
    if (bytes > chatHistoryByteLimit || !content) break;
    history.unshift({ role: message.role, content });
  }
  // The provider conversation must start after a complete exchange and end with the user's request.
  while (history.length > 1 && history[0].role === "assistant") history.shift();
  return history;
}

/** A list the confirmation names; `board` is set when it is not on the board in view. */
export type DeletedList = { id: string; name: string; board?: string; cards: { title: string; boardId?: string }[] };

// Resolve every target against the outline before dispatching any actions.
/** `laneCount` is how many lanes the screen shows; new lists go to the shortest one (issue #53). */
export function prepareActions(workspace: AssistantWorkspace, plan: AssistantPlan, laneCount = 1): { actions: BoardCommand[]; message: string; deletedLists: DeletedList[] } {
  const actions: BoardCommand[] = [];
  const outcomes: string[] = [];
  const current = workspace.boards.find(board => board.id === workspace.current)!;
  // Boards this batch gives to cards; lists may be created in them (issue #78).
  const boards = [...workspace.boards];
  const created = new Map<string, OutlineColumn[]>();
  const pathName = (board: OutlineBoard) => board.path.join(" > ");
  const on = (board: OutlineBoard) => board === current ? "" : ` on ${quoted(board.path.at(-1)!)}`;
  function findBoard(name: string | null) {
    if (name === null) return current;
    // A full path wins; otherwise the board's own title, which must be unique.
    const byPath = boards.filter(board => normalized(pathName(board)) === normalized(name));
    const matches = byPath.length ? byPath : boards.filter(board => normalized(board.path.at(-1)!) === normalized(name));
    if (matches.length !== 1) throw new Error(matches.length
      ? `More than one board is named ${quoted(name)}. Name it by its path, like "Project board > ${clip(name, nameDisplayLimit)}". No changes were made.`
      : `Board ${quoted(name)} was not found. Specify an existing board. No changes were made.`);
    return matches[0];
  }
  // Lists created earlier in this batch count too, so one request can build a board, its lists and their cards.
  function findList(board: OutlineBoard, name: string | null) {
    const lists = [...board.columns, ...created.get(board.id) ?? []];
    const matches = name === null ? [] : lists.filter(column => normalized(column.name) === normalized(name));
    if (matches.length !== 1) throw new Error(matches.length
      ? `More than one list is named ${quoted(name!)}${on(board)}. Rename a list to make the target clear. No changes were made.`
      : `List ${quoted(name ?? "")} was not found${on(board)}. Specify an existing list. No changes were made.`);
    return matches[0];
  }
  for (const operation of plan.operations) {
    if (listOperationTypes.includes(operation.type)) {
      if (operation.card !== null || operation.sourceList !== null || operation.sourceBoard !== null || operation.details !== null ||
        (operation.type === "create-list" && operation.list !== null) ||
        (operation.type === "delete-list" && operation.title !== null)) throw new Error("The assistant returned an invalid list action. No changes were made.");
      if (operation.type !== "delete-list" && !operation.title?.trim()) throw new Error("Lists need a nonblank name. No changes were made.");
      const board = findBoard(operation.board);
      if (operation.type === "create-list") {
        // The assistant does not choose colors; new lists take the next default color.
        const lists = [...board.columns, ...created.get(board.id) ?? []];
        const list: OutlineColumn = { id: crypto.randomUUID(), name: operation.title!.trim(), lane: shortestLane(lists, laneCount), cards: [] };
        created.set(board.id, [...created.get(board.id) ?? [], list]);
        actions.push({ type: "create-list", listId: list.id, name: list.name, color: nextListColor(lists.length), lane: list.lane,
          ...(board !== current && { boardId: board.id }) });
        outcomes.push(`Created list ${quoted(list.name)}${on(board)}.`);
      } else {
        const column = findList(board, operation.list);
        if (operation.type === "rename-list") {
          actions.push({ type: "rename", columnId: column.id, name: operation.title!.trim() });
          outcomes.push(`Renamed list ${quoted(column.name)}${on(board)} to ${quoted(operation.title!.trim())}.`);
        } else {
          actions.push({ type: "delete-list", columnId: column.id });
          outcomes.push(`Deleted list ${quoted(column.name)}${on(board)} and its cards.`);
        }
      }
      continue;
    }
    if (operation.type === "create") {
      const board = findBoard(operation.board);
      const column = findList(board, operation.list);
      if (!operation.title?.trim()) throw new Error("A new card needs a nonblank title. No changes were made.");
      actions.push({ type: "add", columnId: column.id, card: {
        id: crypto.randomUUID(), title: operation.title.trim(), details: operation.details?.trim() ?? "",
      } });
      outcomes.push(`Created ${quoted(operation.title.trim())} in ${clip(column.name, nameDisplayLimit)}${on(board)}.`);
      continue;
    }
    // A card operation that names no card is the model's mistake, not a missing card.
    if (!operation.card?.trim()) throw new Error("The assistant did not say which card to change. Try again, naming the card. No changes were made.");
    const home = findBoard(operation.sourceBoard);
    const source = operation.sourceList === null ? home.columns : [findList(home, operation.sourceList)];
    const matches = source.flatMap(column => column.cards.filter(card =>
      operation.card !== null && normalized(card.title) === normalized(operation.card)));
    if (matches.length !== 1) throw new Error(matches.length
      ? `More than one card is named ${quoted(operation.card!)}${on(home)}. Specify its list; if both are in the same list, give them distinct titles. No changes were made.`
      : `Card ${quoted(operation.card ?? "")} was not found${on(home)}. Use its full title, list and board. No changes were made.`);
    const card = matches[0];
    if (operation.type === "move") {
      const board = findBoard(operation.board);
      const column = findList(board, operation.list);
      actions.push({ type: "move", cardId: card.id, columnId: column.id });
      outcomes.push(`Moved ${quoted(card.title)} to ${clip(column.name, nameDisplayLimit)}${on(board)}.`);
    } else if (operation.type === "create-board") {
      if (card.boardId || boards.some(board => board.cardId === card.id)) throw new Error(`${quoted(card.title)} already has a board. No changes were made.`);
      // The new board is empty, like "+ Board"; later lists in this batch may go on it.
      const board: OutlineBoard = { id: crypto.randomUUID(), path: [...home.path, card.title], cardId: card.id, columns: [] };
      boards.push(board);
      actions.push({ type: "create-board", cardId: card.id, boardId: board.id });
      outcomes.push(`Created a board for ${quoted(card.title)}.`);
    } else {
      if (operation.title === null && operation.details === null) throw new Error("Specify a title or details to edit. No changes were made.");
      if (operation.title !== null && !operation.title.trim()) throw new Error("Card titles cannot be blank. No changes were made.");
      actions.push({ type: "edit", cardId: card.id, title: operation.title ?? undefined, details: operation.details ?? undefined });
      outcomes.push(`Updated ${quoted(operation.title?.trim() ?? card.title)}${on(home)}.`);
    }
  }
  // Check the whole batch as the server will, on a copy of the outline, and collect the lists it deletes.
  const deletedLists: DeletedList[] = [];
  let preview: Workspace = new Map(workspace.boards.map(board => [board.id, { cardId: board.cardId ?? null, columns: board.columns.map(column => ({
    id: column.id, name: column.name, color: "#000000", lane: column.lane, cards: column.cards.map(({ id, title }) => ({ id, title, details: "" })),
  })) }]));
  try {
    parseCommands(actions);
    for (const action of actions) {
      if (action.type === "delete-list") {
        const [boardId, board] = [...preview].find(([, item]) => item.columns.some(column => column.id === action.columnId))!;
        const column = board.columns.find(item => item.id === action.columnId)!;
        const owned = new Map([...preview].filter(([, item]) => item.cardId).map(([id, item]) => [item.cardId!, id]));
        const outlined = boards.find(item => item.id === boardId)!;
        deletedLists.push({ id: column.id, name: column.name, ...(outlined !== current && { board: pathName(outlined) }),
          cards: column.cards.map(card => owned.has(card.id) ? { title: card.title, boardId: owned.get(card.id) } : { title: card.title }) });
      }
      preview = applyWorkspaceCommands(preview, workspace.current, [action]);
    }
  } catch (error) {
    if (error instanceof InvalidCommand && error.message.includes("its own board")) throw new Error(`${error.message} No changes were made.`);
    throw new Error("These actions conflict with one another. Send separate requests. No changes were made.");
  }
  return { actions, message: outcomes.length ? outcomes.join("\n") : plan.message, deletedLists };
}
