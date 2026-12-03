"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { SquareKanban, X } from "lucide-react";
import type { Card } from "./board-state";
import type { DeletedList } from "./assistant-commands";

function DeleteConfirmationDialog({ title, children, confirmLabel, onClose, onDelete }: { title: string; children: ReactNode; confirmLabel: string; onClose: () => void; onDelete: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const [closing, setClosing] = useState<"cancel" | "delete" | null>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    cancel.current!.focus();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (!closing) return;
    const element = dialog.current!;
    let cancelled = false;
    void Promise.allSettled(element.getAnimations().map(animation => animation.finished)).then(() => {
      if (cancelled) return;
      element.close();
      if (closing === "delete") onDelete(); else onClose();
    });
    return () => { cancelled = true; };
  }, [closing, onClose, onDelete]);
  return <dialog ref={dialog} className={`delete-confirmation${closing ? " is-closing" : ""}`} aria-labelledby={titleId} aria-describedby={descriptionId} onCancel={event => { event.preventDefault(); if (!closing) setClosing("cancel"); }} onClick={event => { if (event.target === event.currentTarget && !closing) setClosing("cancel"); }}>
    <h2 id={titleId}>{title}</h2>
    <button type="button" className="icon-button dialog-close" disabled={!!closing} aria-label="Close dialog" onClick={() => setClosing("cancel")}><X size={20} /></button>
    <div id={descriptionId} className="dialog-subtitle">{children}</div>
    <div className="dialog-actions"><button ref={cancel} className="secondary-button" disabled={!!closing} onClick={() => setClosing("cancel")}>Cancel</button><button className="primary-button danger-button" disabled={!!closing} onClick={() => setClosing("delete")}>{confirmLabel}</button></div>
  </dialog>;
}

const names = (titles: string[]) => titles.length === 1 ? <strong>{titles[0]}</strong>
  : <>{titles.slice(0, -1).map((title, index) => <span key={index}>{index ? ", " : ""}<strong>{title}</strong></span>)} and <strong>{titles.at(-1)}</strong></>;

const boardsLead = (count: number, cards: number) => count === cards ? (count === 1 ? "It has a board" : "They have boards")
  : `${count} of them ${count === 1 ? "has a board" : "have boards"}`;

/** A line that warns, with the board icon, that nested boards go too (issue #77). */
function BoardsWarning({ children }: { children: ReactNode }) {
  return <p className="boards-warning"><SquareKanban size={16} strokeWidth={2.2} aria-hidden="true" /><span>{children}</span></p>;
}

/** `board` names the board of a list the assistant deletes elsewhere (issue #78). */
export function DeleteListDialog({ columns, batch = false, onClose, onDelete }: { columns: Pick<DeletedList, "id" | "name" | "board" | "cards">[]; batch?: boolean; onClose: () => void; onDelete: () => void }) {
  return <DeleteConfirmationDialog title={columns.length === 1 ? "Delete this list?" : "Delete these lists?"} confirmLabel={columns.length === 1 ? "Delete list" : "Delete lists"} onClose={onClose} onDelete={onDelete}>
    {columns.map(column => {
      const withBoards = column.cards.filter(card => card.boardId).map(card => card.title);
      return <div key={column.id}>
        <p>{column.cards.length ? <>Deleting <strong>{column.name}</strong>{column.board && <> on <strong>{column.board}</strong></>} also deletes its {column.cards.length} {column.cards.length === 1 ? "card" : "cards"}.</> : <>Delete the empty list <strong>{column.name}</strong>{column.board && <> on <strong>{column.board}</strong></>}?</>}</p>
        {withBoards.length > 0 && <BoardsWarning>
          {boardsLead(withBoards.length, column.cards.length)}, deleted with everything inside: {names(withBoards)}.
        </BoardsWarning>}
      </div>;
    })}<p>This cannot be undone.{batch && " Other changes in this request will be saved together. Cancel keeps the entire board unchanged."}</p>
  </DeleteConfirmationDialog>;
}

export function DeleteCardDialog({ card, onClose, onDelete }: { card: Card; onClose: () => void; onDelete: () => void }) {
  return <DeleteConfirmationDialog title="Delete this card?" confirmLabel={card.boardId ? "Delete card and board" : "Delete card"} onClose={onClose} onDelete={onDelete}>
    <p>Delete <strong>{card.title}</strong>?</p>
    {card.boardId && <BoardsWarning>Its board is deleted too, with every list, card and board inside it.</BoardsWarning>}
    <p>This cannot be undone.</p>
  </DeleteConfirmationDialog>;
}

/** A top-level board (issue #13) goes with everything inside it, nested boards included. */
export function DeleteBoardDialog({ title, onClose, onDelete }: { title: string; onClose: () => void; onDelete: () => void }) {
  return <DeleteConfirmationDialog title="Delete this board?" confirmLabel="Delete board" onClose={onClose} onDelete={onDelete}>
    <p>Delete <strong>{title}</strong> and all its lists and cards?</p>
    <BoardsWarning>Boards inside its cards are deleted too, with everything inside them.</BoardsWarning>
    <p>This cannot be undone.</p>
  </DeleteConfirmationDialog>;
}
