"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Check, ChevronDown, LayoutGrid, Plus, Trash2, X } from "lucide-react";
import type { TopLevelBoard } from "./board-commands";
import { boardHref, openInPlace } from "./board-links";

/**
 * The workspace (issue #13): a top bar button that lists every top-level board, under the button on desktop and
 * as a bottom sheet on phones. A board opens in place; boards are created and deleted from here.
 * Each action receives the top bar button, which takes focus back afterwards.
 */
export function WorkspaceMenu({ boards, current, busy, onOpen, onCreate, onDelete }: {
  boards: TopLevelBoard[];
  /** The top-level board whose tree is in view. */
  current?: string;
  busy: boolean;
  onOpen: (boardId: string) => void;
  onCreate: (trigger: HTMLButtonElement) => void;
  onDelete: (board: TopLevelBoard, trigger: HTMLButtonElement) => void;
}) {
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  function open() {
    const { bottom, left } = button.current!.getBoundingClientRect();
    setPosition({ "--menu-top": `${bottom + 8}px`, "--menu-left": `${left}px` } as CSSProperties);
  }
  function close(then?: () => void) {
    setPosition(null);
    if (then) then(); else button.current?.focus();
  }
  return <>
    <button ref={button} type="button" className="secondary-button boards-toggle" aria-haspopup="dialog" aria-expanded={!!position} onClick={open}>
      <LayoutGrid size={16} aria-hidden="true" /> Boards <ChevronDown size={15} aria-hidden="true" />
    </button>
    {position && <BoardsDialog style={position} boards={boards} current={current} busy={busy} onClose={() => close()}
      onOpen={id => close(() => onOpen(id))}
      onCreate={() => close(() => onCreate(button.current!))}
      onDelete={board => close(() => onDelete(board, button.current!))} />}
  </>;
}

function BoardsDialog({ style, boards, current, busy, onClose, onOpen, onCreate, onDelete }: {
  style: CSSProperties;
  boards: TopLevelBoard[];
  current?: string;
  busy: boolean;
  onClose: () => void;
  onOpen: (boardId: string) => void;
  onCreate: () => void;
  onDelete: (board: TopLevelBoard) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLElement>("[aria-current], a, .boards-create")?.focus();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="boards-menu" style={style} aria-labelledby="boards-menu-title"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="boards-menu-heading">
      <h2 id="boards-menu-title">Boards</h2>
      <button type="button" className="icon-button" aria-label="Close boards" onClick={onClose}><X size={18} aria-hidden="true" /></button>
    </div>
    {boards.length ? <ul>
      {boards.map(board => <li key={board.id}>
        <a href={boardHref(board.id)} aria-current={board.id === current ? "true" : undefined}
          onClick={event => openInPlace(event, () => onOpen(board.id))}>
          <LayoutGrid size={15} aria-hidden="true" /><span>{board.title}</span>
          {board.id === current && <Check size={15} className="boards-current" aria-hidden="true" />}
        </a>
        <button type="button" className="icon-button" aria-label={`Delete board ${board.title}`} disabled={busy} onClick={() => onDelete(board)}>
          <Trash2 size={15} aria-hidden="true" />
        </button>
      </li>)}
    </ul> : <p className="boards-none">No boards yet.</p>}
    <button type="button" className="primary-button boards-create" disabled={busy} onClick={onCreate}>
      <Plus size={16} aria-hidden="true" /> New board
    </button>
  </dialog>;
}
