export const cardPriorities = ["low", "medium", "high", "urgent"] as const;
export type CardPriority = typeof cardPriorities[number];
/** `boardId` is the board this card owns, if any (issue #76). Only the server sets it; commands ignore it. */
export type Card = { id: string; title: string; details: string; priority?: CardPriority; boardId?: string };
/**
 * `color` is the list's dot color as lowercase #rrggbb (issue #51). `lane` is the lane the user placed the
 * list in; within a lane, lists keep their board order. Screens with fewer lanes fold the rest in (issue #53).
 */
export type Column = { id: string; name: string; color: string; lane: number; cards: Card[] };
/** A board change; the board API validates and saves these against a revision. */
export type BoardCommand =
  /** `boardId` puts the list on another board; only the server applies those (issue #78). */
  | { type: "create-list"; listId: string; name: string; color: string; lane: number; boardId?: string }
  | { type: "delete-list"; columnId: string }
  /** Moves a list to position `index` among the other lists of `lane` (issue #53). */
  | { type: "move-list"; columnId: string; lane: number; index: number }
  | { type: "add"; columnId: string; card: Card }
  | { type: "delete"; cardId: string }
  | { type: "edit"; cardId: string; title?: string; details?: string }
  | { type: "set-priority"; cardId: string; priority: CardPriority | null }
  | { type: "rename"; columnId: string; name: string }
  /** The destination list may be on another board; only the server applies those moves (issue #76). */
  | { type: "move"; cardId: string; columnId: string; index?: number }
  /** Gives a card its own empty board (issue #76). Only the server applies it; it does not change the lists. */
  | { type: "create-board"; cardId: string; boardId: string }
  /** Top-level boards (issue #13): created empty, renamed, or deleted with everything inside. Server only. */
  | { type: "add-board"; boardId: string; title: string }
  | { type: "rename-board"; boardId: string; title: string }
  | { type: "delete-board"; boardId: string };

export const initialBoard: Column[] = [
  { id: "ideas", name: "Ideas", color: "#b0b9c8", lane: 0, cards: [
    { id: "c1", title: "Give the homepage a fresh start", details: "Explore a quieter layout with bold typography and more room for the story." },
    { id: "c2", title: "A small moment of delight", details: "Collect a few thoughtful interactions that make everyday tasks feel better." },
    { id: "c3", title: "Rethink the welcome email", details: "Make the first hello feel personal, useful, and unmistakably us." },
  ] },
  { id: "planned", name: "Planned", color: "#79bdf0", lane: 1, cards: [
    { id: "c4", title: "Map the first-time experience", details: "Sketch the journey from landing on the site to that first little win." },
    { id: "c5", title: "Build a color story", details: "Bring together the core palette and check contrast across key surfaces." },
  ] },
  { id: "progress", name: "In progress", color: "#8f98f6", lane: 2, cards: [
    { id: "c6", title: "Design the project overview", details: "One clear place to see what matters and where the work is heading." },
    { id: "c7", title: "Find the right words", details: "Refine headings and button labels. Keep the language warm and direct." },
    { id: "c8", title: "Make it work on mobile", details: "Give the smaller screen the same care as the big one." },
  ] },
  { id: "review", name: "In review", color: "#c08cf0", lane: 0, cards: [
    { id: "c9", title: "Polish the component library", details: "Review spacing, focus states, and the details that hold everything together." },
    { id: "c10", title: "A second pair of eyes", details: "Walk through the prototype and capture anything that feels unclear." },
  ] },
  { id: "done", name: "Done", color: "#5ccfe6", lane: 1, cards: [
    { id: "c11", title: "Set the creative direction", details: "Calm, considered, and a little unexpected. A foundation to build on." },
    { id: "c12", title: "Bring the team together", details: "Align on the problem, the possibilities, and what a good outcome looks like." },
  ] },
];

export function boardReducer(board: Column[], action: BoardCommand): Column[] {
  switch (action.type) {
    case "create-list":
      return action.name.trim() ? [...board, { id: action.listId, name: action.name.trim(), color: action.color, lane: action.lane, cards: [] }] : board;
    case "delete-list":
      return board.filter(column => column.id !== action.columnId);
    case "move-list": {
      const list = board.find(column => column.id === action.columnId)!;
      // Only the order within each lane is visible, so the same lane position is no change.
      if (list.lane === action.lane && board.filter(column => column.lane === action.lane).indexOf(list) === action.index) return board;
      const others = board.filter(column => column !== list);
      const laneLists = others.filter(column => column.lane === action.lane);
      // Before the list now at `index` in the lane, after the lane's last list, or at the end for an empty lane.
      const at = action.index < laneLists.length ? others.indexOf(laneLists[action.index])
        : laneLists.length ? others.indexOf(laneLists.at(-1)!) + 1 : others.length;
      return [...others.slice(0, at), { ...list, lane: action.lane }, ...others.slice(at)];
    }
    case "add":
      if (!action.card.title.trim()) return board;
      return board.map(column => column.id === action.columnId
        ? { ...column, cards: [...column.cards, { ...action.card, title: action.card.title.trim(), details: action.card.details.trim() }] }
        : column);
    case "delete":
      return board.map(column => ({ ...column, cards: column.cards.filter(card => card.id !== action.cardId) }));
    case "edit":
      if (action.title !== undefined && !action.title.trim()) return board;
      return board.map(column => ({ ...column, cards: column.cards.map(card => card.id === action.cardId
        ? { ...card, title: action.title?.trim() ?? card.title, details: action.details?.trim() ?? card.details }
        : card) }));
    case "set-priority":
      return board.map(column => ({ ...column, cards: column.cards.map(card => card.id === action.cardId
        ? action.priority === null ? { id: card.id, title: card.title, details: card.details, ...(card.boardId && { boardId: card.boardId }) } : { ...card, priority: action.priority }
        : card) }));
    case "create-board":
    case "add-board":
    case "rename-board":
    case "delete-board":
      return board;
    case "rename":
      if (!action.name.trim()) return board;
      return board.map(column => column.id === action.columnId ? { ...column, name: action.name.trim() } : column);
    case "move": {
      const source = board.find(column => column.cards.some(card => card.id === action.cardId))!;
      if (source.id === action.columnId) {
        if (action.index === undefined) return board;
        const currentIndex = source.cards.findIndex(card => card.id === action.cardId);
        if (currentIndex === action.index) return board;

        const cards = [...source.cards];
        const [card] = cards.splice(currentIndex, 1);
        cards.splice(action.index, 0, card);
        return board.map(column => column === source ? { ...column, cards } : column);
      }
      const card = source.cards.find(card => card.id === action.cardId)!;
      return board.map(column => column.id === source.id
        ? { ...column, cards: column.cards.filter(item => item.id !== card.id) }
        : column.id === action.columnId ? { ...column, cards: [...column.cards.slice(0, action.index ?? column.cards.length), card, ...column.cards.slice(action.index ?? column.cards.length)] } : column);
    }
  }
}
