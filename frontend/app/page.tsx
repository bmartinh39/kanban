"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors, type DragCancelEvent, type DragEndEvent, type DragOverEvent } from "@dnd-kit/core";
import { Bot, Clock, LayoutGrid, Plus, SquareKanban } from "lucide-react";
import { columnCoordinates } from "./keyboard-coordinates";
import { boardCollisionDetection } from "./drag-collision";
import { createDragAnnouncements, getCardMove, getListMove } from "./drag-announcements";
import { boardReducer, type BoardCommand, type Card, type CardPriority, type Column } from "./board-state";
import { boardInUrl, fetchBoard, useBoard } from "./use-board";
import type { BoardSnapshot, TopLevelBoard } from "./board-commands";
import { BoardHeader } from "./board-header";
import { boardHref, openInPlace } from "./board-links";
import { AssistantChat } from "./assistant-chat";
import { DeleteBoardDialog, DeleteCardDialog, DeleteListDialog } from "./delete-list-dialog";
import { prepareActions, type AssistantPlan, type AssistantWorkspace } from "./assistant-commands";
import { AddItemDialog } from "./add-item-dialog";
import { BoardColumn, BoardLane, ListDragPreview } from "./board-column";
import { shortestLane, visibleLanes } from "./board-lanes";
import { useLaneCount } from "./use-lane-count";
import { nextListColor } from "./list-colors";
import { CardDragPreview } from "./task-card";
import { WorkspaceMenu } from "./workspace-menu";
import { AccountMenu } from "./account-menu";
import { authClient, fetchAccount, type Account } from "./account";
import { SignInDialog, type AuthScreen } from "./sign-in-dialog";

const emptyBoard: Column[] = [];
const dragInstructions = "Press Space to pick up a card or list. Use Up and Down to reorder a card within its column, " +
  "and Left and Right to move it to another column. A list moves to the previous or next position with Left and Right, " +
  "and up or down its lane with Up and Down. Press Space to drop, or Escape to cancel.";

/** Whether a board read back after a failed save already contains the command's result. */
function committed(snapshot: BoardSnapshot | null, action: BoardCommand) {
  const board = snapshot?.columns ?? [];
  const cards = board.flatMap(column => column.cards);
  switch (action.type) {
    case "add-board": return !!snapshot?.boards.some(item => item.id === action.boardId);
    case "rename-board": return !!snapshot?.boards.some(item => item.id === action.boardId && item.title === action.title);
    case "add": return cards.some(card => card.id === action.card.id);
    case "create-list": return board.some(column => column.id === action.listId);
    case "rename": return board.some(column => column.id === action.columnId && column.name === action.name);
    case "edit": return cards.some(card => card.id === action.cardId &&
      (action.title === undefined || card.title === action.title) &&
      (action.details === undefined || card.details === action.details));
    default: return false;
  }
}

/** A board's shape, blurred behind the sign-in dialog: no real data loads before signing in (issue #93). */
function SignedOutBackdrop() {
  return <div className="auth-backdrop" aria-hidden="true">
    <div className="auth-backdrop-bar"><span className="brand-mark"><span /><span /><span /><span /></span><span className="auth-backdrop-title" /></div>
    <div className="auth-backdrop-grid">{[[96, 120, 80], [120, 96], [96, 96, 120], [80]].map((cards, index) => <div key={index}>
      <span />{cards.map((height, card) => <span key={card} style={{ height }} />)}
    </div>)}</div>
  </div>;
}

/**
 * Signed out, the sign-in dialog comes first; signing in shows the board in the URL, so a requested board
 * (`/?board=<id>`) opens afterwards (issue #93). A password reset link lands here with `?token=` or `?error=`, and
 * Google sign-in (issue #95) with any other `?error=`, which the sign-in screen explains.
 */
export default function Page() {
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [reset, setReset] = useState<{ screen: AuthScreen; token?: string } | null>(null);
  const [googleError, setGoogleError] = useState<string>();
  function check() {
    setFailed(false);
    fetchAccount().then(setAccount, () => setFailed(true));
  }
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const token = query.get("token");
    const error = query.get("error");
    const resetLink = token || error === "INVALID_TOKEN";
    if (error && !resetLink) window.history.replaceState(null, "", boardHref(query.get("board") ?? undefined));
    // A state update in an effect is fine here: the URL is only known in the browser.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (resetLink) setReset(token ? { screen: "new-password", token } : { screen: "invalid-link" }); else if (error) setGoogleError(error);
    check();
  }, []);
  function signedIn(next: Account) {
    if (reset) window.history.replaceState(null, "", boardHref());
    setReset(null);
    setAccount(next);
  }
  if (failed) return <main className="board-loading">
    <h1>Forma</h1>
    <p role="alert">Could not reach Forma. Check your connection and retry.</p>
    <button className="primary-button" onClick={check}>Retry</button>
  </main>;
  if (account === undefined) return <main className="board-loading"><h1>Forma</h1><p role="status">Loading your board...</p></main>;
  if (account && !reset) return <Board account={account} googleError={googleError} />;
  return <>
    <SignedOutBackdrop />
    <SignInDialog initial={reset?.screen ?? "sign-in"} resetToken={reset?.token} googleError={googleError} onSignedIn={signedIn} />
  </>;
}

function Board({ account, googleError }: { account: Account; googleError?: string }) {
  const storage = useBoard();
  // A guest (issue #94) opens the account dialog to register or sign in; either way their boards come along.
  // A guest back from a failed Google sign-in (issue #95) sees why.
  const [joining, setJoining] = useState<"register" | "sign-in" | null>(account.guest && googleError ? "sign-in" : null);
  const createAccount = () => setJoining("register");
  const [dropPreview, setDropPreview] = useState<Column[] | null>(null);
  const savedBoard = storage.snapshot?.columns ?? emptyBoard;
  const board = dropPreview ?? savedBoard;
  const busy = storage.saving || !storage.available;

  function dispatch(action: BoardCommand) {
    return storage.save([action]).catch(() => {});
  }
  // For forms: resolves to null once saved, or to an error so the form keeps its draft and shows it. A form shows
  // the error itself, so it is quiet; without one to show it, pass `quiet: false` for the board's notice.
  async function saveCommand(action: BoardCommand, quiet = true): Promise<string | null> {
    try {
      await storage.save([action], undefined, undefined, { quiet });
      return null;
    } catch (error) {
      // A failed save is read back. If that shows the command committed, treat it as saved.
      return committed(storage.current.current, action) ? null : (error as Error).message;
    }
  }
  // The batch is saved against the revision it was planned for; a changed board is rejected, never merged.
  async function applyAssistant(workspace: AssistantWorkspace, plan: AssistantPlan, revision: number) {
    const { actions, message } = prepareActions(workspace, plan, laneCount);
    // The assistant shows a failure in its conversation.
    await storage.save(actions, revision, undefined, { quiet: true });
    return message;
  }

  const [addingTo, setAddingTo] = useState<string | null>(null);
  const [addingList, setAddingList] = useState(false);
  const [deletingCard, setDeletingCard] = useState<{ card: Card; columnId: string } | null>(null);
  const [deletingList, setDeletingList] = useState<Column | null>(null);
  const [addingBoard, setAddingBoard] = useState(false);
  const [deletingBoard, setDeletingBoard] = useState<TopLevelBoard | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [listDrop, setListDrop] = useState<{ before?: string; laneEnd?: number } | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantCollapsed, setAssistantCollapsed] = useState(false);
  const assistantLauncher = useRef<HTMLButtonElement>(null);
  /** The control that opened the current dialog; focus returns to it. */
  const addTrigger = useRef<HTMLButtonElement>(null);
  const boardViewport = useRef<HTMLDivElement>(null);
  const [laneCount, laneGrid] = useLaneCount();
  // Follow-ups that wait for a save to settle: focus or scroll the right element afterwards.
  const keyboardDrop = useRef<string | null>(null);
  const keyboardListDrop = useRef<string | null>(null);
  const createdList = useRef<string | null>(null);
  const deletedList = useRef(false);
  const deletedCardColumn = useRef<string | null>(null);
  const boardTitle = useRef<HTMLHeadingElement>(null);
  const navigating = useRef(false);
  const transitions = useRef(0);

  // Each board has its own URL (issue #77). Moving between boards keeps this page, so the assistant's
  // conversation and draft survive. The next board is read first, then swapped in by a view transition: the
  // card grows into its board, and going back shrinks the board into its card.
  async function openBoard(boardId: string | undefined, push = true) {
    if (navigating.current || storage.saving) return;
    navigating.current = true;
    try {
      let next: BoardSnapshot | undefined;
      // A missing board or failed read is shown by show(), which loads the board again and reports it.
      try { next = await fetchBoard(boardId); } catch { /* next stays undefined */ }
      if (push) window.history.pushState(null, "", boardHref(boardId));
      const leaving = storage.current.current?.path;
      const opening = !!leaving && next?.path?.at(-2)?.boardId === leaving.at(-1)!.boardId;
      // Going up: the card on the destination board that leads down to the board being left.
      const up = !leaving ? -1 : leaving.findIndex(board => board.boardId === next?.path?.at(-1)!.boardId);
      const intoCard = up >= 0 && up < leaving!.length - 1 ? leaving![up + 1].cardId : undefined;
      const morph = (cardId?: string) => Array.from(document.querySelectorAll<HTMLElement>("[data-testid]"))
        .find(element => cardId && element.dataset.testid === `card-${cardId}`);
      const root = document.documentElement;
      const frame = document.querySelector<HTMLElement>(".app-shell main")!;
      // The growing panel (data-board-morph) runs between the card and the board frame. The board frame that is
      // not the panel (data-board-fade) fades out when opening and fades in when going back.
      const mark = (panel?: Element, fading?: Element) => {
        document.querySelectorAll("[data-board-morph], [data-board-fade]").forEach(element => {
          element.removeAttribute("data-board-morph");
          element.removeAttribute("data-board-fade");
        });
        panel?.setAttribute("data-board-morph", "");
        fading?.setAttribute("data-board-fade", "");
      };
      const update = () => {
        flushSync(() => { setDropPreview(null); storage.show(boardId, next); });
        if (root.dataset.boardTransition === "morph") mark(opening ? frame : morph(intoCard), opening ? undefined : frame);
        window.scrollTo(0, 0);
        boardTitle.current?.focus({ preventScroll: true });
      };
      if (!next || !document.startViewTransition) return update();
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const source = opening ? morph(next.path!.at(-1)!.cardId) : intoCard ? frame : undefined;
      root.dataset.boardTransition = reduced || !source ? "fade" : "morph";
      if (!reduced && source) mark(source, opening ? frame : undefined);
      const transition = document.startViewTransition(update);
      const ticket = ++transitions.current;
      // Clean up after the animation unless a newer transition (say, a quick Back) already replaced it.
      void transition.finished.catch(() => {}).then(() => {
        if (ticket !== transitions.current) return;
        delete root.dataset.boardTransition;
        mark();
      });
      await transition.updateCallbackDone.catch(() => {});
    } finally { navigating.current = false; }
  }
  // Back and Forward show the board in the URL they land on.
  const onPopState = useEffectEvent(() => void openBoard(boardInUrl(), false));
  useEffect(() => {
    const handler = () => onPopState();
    window.addEventListener("popstate", handler);
    return () => window.removeEventListener("popstate", handler);
  }, []);
  const path = storage.snapshot?.path;
  const title = path?.at(-1)!.title;
  useEffect(() => { document.title = title ? `Forma | ${title}` : "Forma"; }, [title]);

  async function createBoard(cardId: string) {
    const boardId = crypto.randomUUID();
    if (!await saveCommand({ type: "create-board", cardId, boardId }, false)) await openBoard(boardId);
  }
  // Top-level boards (issue #13), from the workspace menu.
  async function addBoard(boardId: string, name: string) {
    const error = await saveCommand({ type: "add-board", boardId, title: name.trim() });
    if (error) return error;
    flushSync(() => setAddingBoard(false));
    await openBoard(boardId);
    return null;
  }
  async function deleteBoard(board: TopLevelBoard) {
    setDeletingBoard(null);
    if (board.id !== path?.[0].boardId) {
      await dispatch({ type: "delete-board", boardId: board.id });
      addTrigger.current?.focus({ preventScroll: true });
      return;
    }
    // The board in view goes, so the save asks for the first remaining board, which is then shown at `/`.
    try { await storage.save([{ type: "delete-board", boardId: board.id }], undefined, null); } catch { return; }
    window.history.replaceState(null, "", boardHref());
    boardTitle.current?.focus({ preventScroll: true });
  }

  // Lists and cards resize between two layouts. A view transition morphs each box once and
  // crossfades its re-wrapped text, instead of re-wrapping on every animation frame.
  function collapseAssistant(collapsed: boolean, afterUpdate?: () => void) {
    const update = () => {
      flushSync(() => setAssistantCollapsed(collapsed));
      afterUpdate?.();
    };
    if (!document.startViewTransition || window.matchMedia("(prefers-reduced-motion: reduce)").matches) update();
    else document.startViewTransition(update);
  }
  function openAssistant(event: MouseEvent<HTMLButtonElement>) {
    event.currentTarget.focus();
    // The same launcher opens the mobile drawer or re-expands the collapsed desktop panel.
    if (window.matchMedia("(max-width: 700px)").matches) setAssistantOpen(true);
    else collapseAssistant(false);
  }

  // Lists sit in lanes, so DOM order is not board order; find a list by its id.
  function listElement(id: string) {
    return Array.from(boardViewport.current?.querySelectorAll<HTMLElement>("[data-list]") ?? []).find(element => element.dataset.list === id);
  }
  useLayoutEffect(() => {
    if (storage.saving || !deletedList.current) return;
    deletedList.current = false;
    document.querySelector<HTMLButtonElement>(".add-list")?.focus({ preventScroll: true });
  }, [savedBoard, storage.saving]);
  useLayoutEffect(() => {
    if (storage.saving || !deletedCardColumn.current) return;
    listElement(deletedCardColumn.current)?.querySelector<HTMLButtonElement>(".add-card")?.focus({ preventScroll: true });
    deletedCardColumn.current = null;
  }, [savedBoard, storage.saving]);
  useLayoutEffect(() => {
    if (storage.saving || !createdList.current) return;
    listElement(createdList.current)?.querySelector(".column-header")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    createdList.current = null;
  }, [savedBoard, storage.saving]);
  useLayoutEffect(() => {
    // Lanes are re-dealt on drop, so the moved list remounts and its header needs focus again.
    if (storage.saving || !keyboardListDrop.current) return;
    listElement(keyboardListDrop.current)?.querySelector<HTMLElement>(".column-header")?.focus();
    keyboardListDrop.current = null;
  }, [board, storage.saving]);
  useLayoutEffect(() => {
    if (storage.saving || !keyboardDrop.current) return;
    const cardId = keyboardDrop.current;
    keyboardDrop.current = null;
    const card = Array.from(boardViewport.current?.querySelectorAll<HTMLElement>("[data-testid]") ?? [])
      .find(element => element.dataset.testid === `card-${cardId}`);
    card?.focus();
  }, [board, storage.saving]);

  function openAddList(event: MouseEvent<HTMLButtonElement>) {
    if (busy || activeId !== null) return;
    addTrigger.current = event.currentTarget;
    setAddingList(true);
  }
  function closeDialog() {
    // Remove the modal before focusing: while it is open the rest of the page is inert. After an awaited
    // save, a deferred render could otherwise run after a scheduled focus and drop it.
    flushSync(() => {
      setAddingTo(null);
      setAddingList(false);
    });
    setAddingBoard(false);
    // The empty board's Add list button is gone once a list exists; the toolbar's takes its place.
    (addTrigger.current?.isConnected ? addTrigger.current : document.querySelector<HTMLButtonElement>(".add-list"))?.focus();
  }
  async function addCard(columnId: string, id: string, title: string, details: string, priority?: CardPriority) {
    const error = await saveCommand({ type: "add", columnId, card: priority ? { id, title, details, priority } : { id, title, details } });
    if (!error) closeDialog();
    return error;
  }
  async function createList(listId: string, name: string, color: string) {
    createdList.current = listId;
    // New lists go to the bottom of the shortest visible lane (issue #53).
    const error = await saveCommand({ type: "create-list", listId, name, color, lane: shortestLane(savedBoard, laneCount) });
    if (error) createdList.current = null;
    else closeDialog();
    return error;
  }
  function deleteCard({ card, columnId }: { card: Card; columnId: string }) {
    deletedCardColumn.current = columnId;
    setDeletingCard(null);
    dispatch({ type: "delete", cardId: card.id });
  }
  function deleteList(column: Column) {
    deletedList.current = true;
    setDeletingList(null);
    dispatch({ type: "delete-list", columnId: column.id });
  }
  function cancelDelete() {
    setDeletingList(null);
    setDeletingCard(null);
    setDeletingBoard(null);
    requestAnimationFrame(() => addTrigger.current?.focus({ preventScroll: true }));
  }

  function handleDragCancel({ activatorEvent }: DragCancelEvent) {
    setActiveId(null);
    setListDrop(null);
    const target = activatorEvent.target;
    if (activatorEvent instanceof KeyboardEvent && target instanceof HTMLElement) {
      // The handle may still have focus while the board is scrolled to another column.
      requestAnimationFrame(() => target.scrollIntoView({ block: "nearest", inline: "nearest" }));
    }
  }
  // A dragged list's landing spot, marked only when the drop would change something (issue #53).
  function handleDragOver(event: DragOverEvent) {
    const target = event.over?.data.current;
    setListDrop(!getListMove(event, board) ? null : target?.type === "lane" ? { laneEnd: target.lane } : { before: String(event.over!.id) });
  }
  async function handleDragEnd(event: DragEndEvent) {
    const move = getCardMove(event) ?? getListMove(event, board);
    setActiveId(null);
    setListDrop(null);
    if (!move) return;
    if (event.activatorEvent instanceof KeyboardEvent) {
      if (move.type === "move") keyboardDrop.current = move.cardId;
      else keyboardListDrop.current = move.columnId;
    }
    // Commit the visual position before the overlay measures its landing target.
    // Keep the saved snapshot/revision untouched until the server confirms the move.
    setDropPreview(boardReducer(board, move));
    try { await storage.save([move]); } catch { /* The persistence hook shows recovery feedback. */ }
    finally { setDropPreview(null); }
  }

  const announcements = useMemo(() => createDragAnnouncements(savedBoard), [savedBoard]);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: columnCoordinates, scrollBehavior: "auto" }),
  );
  const activeCard = board.flatMap(column => column.cards).find(card => card.id === activeId);
  const activeList = board.find(column => `list:${column.id}` === activeId);
  const addingColumn = board.find(column => column.id === addingTo);
  const saveStatus = storage.saving ? "Saving..." : !storage.available ? "Disconnected" : storage.error ? "Save error" : "Saved";
  // An ended session asks to sign in again over the board, keeping its place and the assistant's conversation
  // (issue #93). The board then reloads; nothing unsaved is replayed. Another account starts the page afresh.
  const signIn = storage.signedOut ? <SignInDialog initial="expired" onSignedIn={next => {
    if (next.id === account.id) void storage.load(); else window.location.reload();
  }} /> : joining && <SignInDialog initial={joining} guest googleError={googleError} onClose={() => setJoining(null)} onSignedIn={() => window.location.reload()} />;
  async function signOut() {
    await authClient.signOut().catch(() => {});
    window.location.reload();
  }

  if (!storage.snapshot) {
    if (signIn) return <><SignedOutBackdrop />{signIn}</>;
    return <main className="board-loading">
      <h1>Forma</h1>
      {storage.missing ? <>
        <p role="alert">This board no longer exists.</p>
        <a className="primary-button" href={boardHref()} onClick={event => openInPlace(event, () => void openBoard(undefined))}>Go to your boards</a>
      </> : storage.loading ? <p role="status">Loading your board...</p> : <>
        <p role="alert">{storage.error}</p>
        <button className="primary-button" onClick={() => void storage.load()}>Retry loading board</button>
      </>}
    </main>;
  }

  return <div className={`app-shell${assistantCollapsed ? " assistant-collapsed" : ""}`}>
    <header className="topbar">
      <div className="brand" aria-label="Forma">
        <span className="brand-mark" aria-hidden="true"><span /><span /><span /><span /></span>
        forma<span className="brand-period">.</span>
      </div>
      <WorkspaceMenu boards={storage.snapshot.boards} current={path?.[0].boardId} busy={busy}
        onOpen={boardId => void openBoard(boardId)}
        onCreate={trigger => { addTrigger.current = trigger; setAddingBoard(true); }}
        onDelete={(board, trigger) => { addTrigger.current = trigger; setDeletingBoard(board); }} />
      <button
        type="button"
        ref={assistantLauncher}
        className="secondary-button assistant-toggle"
        aria-expanded={assistantOpen}
        aria-controls="board-assistant"
        aria-label="AI Assistant"
        onClick={openAssistant}
      >
        <Bot size={17} aria-hidden="true" /><span className="toggle-label">AI Assistant</span>
      </button>
      <AccountMenu account={account} onSignOut={() => void signOut()} onCreateAccount={createAccount} onSignIn={() => setJoining("sign-in")} />
    </header>
    {account.guest && <div className="guest-banner" role="status">
      <Clock size={16} aria-hidden="true" />
      <span><span className="guest-banner-long">You are trying the demo. Boards you make here are deleted after </span><span className="guest-banner-short">Demo boards are deleted after </span><strong>30 days without a visit</strong>.<span className="guest-banner-long"> Create an account to keep them.</span></span>
      <button type="button" className="auth-link" onClick={createAccount}><span className="guest-banner-long">Keep my boards</span><span className="guest-banner-short">Create an account to keep them</span></button>
    </div>}
    <main>
      <div className="board-toolbar">
        {path ? <BoardHeader path={path} titleRef={boardTitle} busy={busy} onNavigate={boardId => void openBoard(boardId)}
          onRename={name => saveCommand(path.length > 1 ? { type: "edit", cardId: path.at(-1)!.cardId!, title: name }
            : { type: "rename-board", boardId: path[0].boardId, title: name })} />
          : <div className="board-label"><LayoutGrid size={19} aria-hidden="true" /><h1 ref={boardTitle} tabIndex={-1}>Boards</h1></div>}
        <span className="save-status" aria-live="polite">{saveStatus}</span>
        {board.length > 0 && <button className="primary-button add-list" aria-disabled={busy || activeId !== null} onClick={openAddList}>
          <Plus size={16} aria-hidden="true" /> Add list
        </button>}
      </div>
      {storage.error && <div className="storage-error">
        <p role="alert">{storage.error}</p>
        <button className="secondary-button" disabled={storage.loading || storage.saving} onClick={() => void storage.load()}>Reload board</button>
      </div>}
      {!storage.error && storage.notice && <div className="storage-error">
        <p role="alert">{storage.notice}</p>
        {account.guest && <button className="secondary-button" onClick={createAccount}>Create account</button>}
      </div>}
      <DndContext
        id="project-board"
        sensors={sensors}
        collisionDetection={args => boardCollisionDetection(args, boardViewport.current?.getBoundingClientRect(), new DOMRect(0, 0, window.innerWidth, window.innerHeight))}
        onDragStart={event => setActiveId(String(event.active.id))}
        onDragOver={handleDragOver}
        onDragCancel={handleDragCancel}
        onDragEnd={handleDragEnd}
        accessibility={{ announcements, screenReaderInstructions: { draggable: dragInstructions } }}
      >
        <div ref={boardViewport} className="board-scroll" aria-label="Project board columns" tabIndex={0}>
          <div ref={laneGrid} className="board-grid">{visibleLanes(board, laneCount).map((lane, laneIndex) => <BoardLane
            key={laneIndex}
            lane={laneIndex}
            count={laneCount}
            dropAtEnd={listDrop?.laneEnd === laneIndex}
          >
            {lane.map(({ list: column, index }) => <BoardColumn
            key={column.id}
            column={column}
            index={index}
            visibleLane={laneIndex}
            laneCount={laneCount}
            dropBefore={listDrop?.before === column.id}
            busy={busy}
            onAdd={trigger => { addTrigger.current = trigger; setAddingTo(column.id); }}
            onDelete={(card, trigger) => { addTrigger.current = trigger; setDeletingCard({ card, columnId: column.id }); }}
            onDeleteList={trigger => { addTrigger.current = trigger; setDeletingList(column); }}
            onRename={name => saveCommand({ type: "rename", columnId: column.id, name: name.trim() })}
            onEdit={(cardId, changes) => saveCommand({ type: "edit", cardId, ...changes })}
            onPriority={(cardId, priority) => dispatch({ type: "set-priority", cardId, priority })}
            onCreateBoard={cardId => void createBoard(cardId)}
            onOpenBoard={boardId => void openBoard(boardId)}
            />)}
          </BoardLane>)}</div>
          {!path && <section className="empty-board" aria-labelledby="empty-board-title">
            <span className="empty-board-icon"><LayoutGrid size={26} strokeWidth={1.8} aria-hidden="true" /></span>
            <h2 id="empty-board-title">No boards yet</h2>
            <p>Create a board to start organizing your work.</p>
            <button className="primary-button add-board" aria-disabled={busy} onClick={event => {
              if (busy) return;
              addTrigger.current = event.currentTarget;
              setAddingBoard(true);
            }}>
              <Plus size={16} aria-hidden="true" /> New board
            </button>
          </section>}
          {path && !board.length && <section className="empty-board" aria-labelledby="empty-board-title">
            <span className="empty-board-icon"><SquareKanban size={26} strokeWidth={1.8} aria-hidden="true" /></span>
            <h2 id="empty-board-title">This board is empty</h2>
            <p>Add a list to start organizing {title}.</p>
            <button className="primary-button add-list" aria-disabled={busy} onClick={openAddList}>
              <Plus size={16} aria-hidden="true" /> Add list
            </button>
          </section>}
        </div>
        <DragOverlay>{activeCard ? <CardDragPreview card={activeCard} /> : activeList && <ListDragPreview column={activeList} />}</DragOverlay>
      </DndContext>
      <AssistantChat
        drawerOpen={assistantOpen}
        onCloseDrawer={() => setAssistantOpen(false)}
        collapsed={assistantCollapsed}
        onCollapse={() => collapseAssistant(true, () => assistantLauncher.current?.focus())}
        boardId={path?.at(-1)!.boardId}
        revision={storage.snapshot.revision}
        disabled={busy || !path}
        onRefresh={() => void storage.load()}
        onApply={applyAssistant}
        onCreateAccount={account.guest ? () => { setAssistantOpen(false); createAccount(); } : undefined}
      />
    </main>
    {addingColumn && <AddItemDialog
      columnName={addingColumn.name}
      onClose={closeDialog}
      onAdd={(id, title, details, _color, priority) => addCard(addingColumn.id, id, title, details, priority)}
    />}
    {addingList && <AddItemDialog defaultColor={nextListColor(savedBoard.length)} onClose={closeDialog} onAdd={(listId, name, _details, color) => createList(listId, name, color)} />}
    {deletingCard && <DeleteCardDialog card={deletingCard.card} onClose={cancelDelete} onDelete={() => deleteCard(deletingCard)} />}
    {addingBoard && <AddItemDialog board onClose={closeDialog} onAdd={(boardId, name) => addBoard(boardId, name)} />}
    {deletingBoard && <DeleteBoardDialog title={deletingBoard.title} onClose={cancelDelete} onDelete={() => void deleteBoard(deletingBoard)} />}
    {deletingList && <DeleteListDialog columns={[deletingList]} onClose={cancelDelete} onDelete={() => deleteList(deletingList)} />}
    {signIn}
  </div>;
}
