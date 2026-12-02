import { ArrowRight, Plus, SquareKanban } from "lucide-react";
import type { Card } from "./board-state";
import { boardHref, openInPlace } from "./board-links";

/**
 * The strip along the bottom of a card (issue #77): "+ Board" gives the card its own board and opens it;
 * "Board ->" opens the board it has. Like the top strip, it never starts a card drag.
 */
export function CardBoardButton({ card, busy, onCreate, onOpen }: {
  card: Card;
  busy: boolean;
  onCreate: () => void;
  onOpen: (boardId: string) => void;
}) {
  if (card.boardId) {
    const boardId = card.boardId;
    return <a className="card-board has-board" href={boardHref(boardId)} aria-label={`Open board ${card.title}`}
      onClick={event => openInPlace(event, () => onOpen(boardId))}>
      <SquareKanban size={13} strokeWidth={2.2} aria-hidden="true" />Board<ArrowRight size={12} strokeWidth={2.6} aria-hidden="true" />
    </a>;
  }
  return <button type="button" className="card-board" aria-disabled={busy} aria-label={`Create a board for ${card.title}`}
    onClick={() => { if (!busy) onCreate(); }}>
    <Plus size={12} strokeWidth={2.6} aria-hidden="true" />Board
  </button>;
}
