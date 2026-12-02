import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ChevronLeft, ChevronRight, LayoutGrid, SquareKanban } from "lucide-react";
import type { BoardSnapshot } from "./board-commands";
import { boardHref, openInPlace } from "./board-links";
import { fieldCharacterLimit } from "./limits";

type BoardPath = NonNullable<BoardSnapshot["path"]>;
/** The top-level board is shown at `/`; only one is exposed for now (issue #13). */
const hrefOf = (path: BoardPath, index: number) => boardHref(index ? path[index].boardId : undefined);

/**
 * The board's title (issue #77). A nested board shows a breadcrumb from the top-level board, or on phones a
 * link back to its parent, and its title (the owning card's title) is edited in place like a list name.
 */
export function BoardHeader({ path, titleRef, busy, onNavigate, onRename }: {
  path?: BoardPath;
  /** Receives focus after moving to another board. */
  titleRef: RefObject<HTMLHeadingElement | null>;
  busy: boolean;
  /** `undefined` is the top-level board. */
  onNavigate: (boardId: string | undefined) => void;
  /** Resolves to an error message, or null once saved. */
  onRename: (title: string) => Promise<string | null>;
}) {
  if (!path) {
    return <div className="board-label"><LayoutGrid size={19} aria-hidden="true" /><h1 ref={titleRef} tabIndex={-1}>Project board</h1></div>;
  }
  const ancestors = path.slice(0, -1);
  const parent = ancestors.length - 1;
  const go = (index: number) => onNavigate(index ? path[index].boardId : undefined);
  return <div className="board-heading">
    <nav aria-label="Breadcrumb" className="breadcrumb">
      <ol>
        {ancestors.map((board, index) => <li key={board.boardId}>
          <a href={hrefOf(path, index)} onClick={event => openInPlace(event, () => go(index))}>
            {!index && <LayoutGrid size={13} strokeWidth={2.2} aria-hidden="true" />}{board.title}
          </a>
          <ChevronRight size={12} strokeWidth={2.4} aria-hidden="true" />
        </li>)}
        <li aria-current="page">{path.at(-1)!.title}</li>
      </ol>
      <a className="breadcrumb-back" href={hrefOf(path, parent)} onClick={event => openInPlace(event, () => go(parent))}>
        <ChevronLeft size={18} strokeWidth={2.4} aria-hidden="true" />{ancestors[parent].title}
      </a>
    </nav>
    <div className="board-label">
      <SquareKanban size={19} aria-hidden="true" />
      <BoardTitle key={path.at(-1)!.boardId} title={path.at(-1)!.title} titleRef={titleRef} busy={busy} onRename={onRename} />
    </div>
  </div>;
}

// Edited in place like a list name (issue #60): click or Enter starts, Enter or leaving saves, Escape cancels,
// and a blank or unchanged title keeps the current one. The draft stays open until the save is confirmed.
function BoardTitle({ title, titleRef, busy, onRename }: {
  title: string;
  titleRef: RefObject<HTMLHeadingElement | null>;
  busy: boolean;
  onRename: (title: string) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const pendingCaret = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (pendingCaret.current === null || !input.current) return;
    input.current.focus();
    input.current.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  });

  function start(caret = title.length) {
    if (busy || draft !== null) return;
    pendingCaret.current = caret;
    setDraft(title);
  }
  function startFromClick() {
    const selection = window.getSelection();
    // A drag that selected text is left alone so the title can still be copied.
    if (selection && !selection.isCollapsed) return;
    start(selection?.anchorNode && titleRef.current?.contains(selection.anchorNode) ? selection.anchorOffset : undefined);
  }
  async function finish(save: boolean, returnFocus: boolean) {
    if (draft === null || saving) return;
    if (save && draft.trim() && draft !== title) {
      setSaving(true);
      const failure = await onRename(draft.trim());
      setSaving(false);
      if (failure) {
        setError(failure);
        return;
      }
    }
    // Render the heading again before focusing it; after an awaited save a deferred render could drop the focus.
    flushSync(() => {
      setError("");
      setDraft(null);
    });
    if (returnFocus) titleRef.current?.focus({ preventScroll: true });
  }
  function handleEditorKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || (event.key !== "Escape" && event.key !== "Enter")) return;
    event.preventDefault();
    void finish(event.key === "Enter", true);
  }
  function handleTitleKey(event: KeyboardEvent<HTMLHeadingElement>) {
    if (event.key !== "Enter" && event.key !== "F2") return;
    event.preventDefault();
    start();
  }

  if (draft === null) {
    return <h1 ref={titleRef} className="editable-text" tabIndex={busy ? -1 : 0} onClick={startFromClick} onKeyDown={handleTitleKey}>{title}</h1>;
  }
  return <>
    <input ref={input} className="board-title-editor" aria-label="Board title" aria-invalid={!!error}
      aria-describedby={error ? "board-title-error" : undefined} value={draft} maxLength={fieldCharacterLimit} readOnly={saving}
      onChange={event => setDraft(event.target.value)} onKeyDown={handleEditorKey} onBlur={() => void finish(true, false)} />
    {error && <p role="alert" id="board-title-error" className="form-error">{error}</p>}
  </>;
}
