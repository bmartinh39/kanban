"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { Bot, LockKeyhole, PanelRightClose, Send, X } from "lucide-react";
import { boundedHistory, isRecord, parsePlan, prepareActions, type AssistantPlan, type AssistantWorkspace, type ChatMessage, type DeletedList } from "./assistant-commands";
import { chatMessageCharacterLimit } from "./limits";
import { DeleteListDialog } from "./delete-list-dialog";
import { validRevision } from "./board-commands";

const mobileViewport = "(max-width: 700px)";

function subscribeToViewport(onChange: () => void) {
  const query = window.matchMedia(mobileViewport);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

export function AssistantChat({ drawerOpen, onCloseDrawer, collapsed, onCollapse, boardId, revision, disabled, onRefresh, onApply, onCreateAccount }: { drawerOpen: boolean; onCloseDrawer: () => void; collapsed: boolean; onCollapse: () => void; /** The board in view; none is the default board. */ boardId?: string; revision: number; disabled: boolean; onRefresh: () => void; onApply: (workspace: AssistantWorkspace, plan: AssistantPlan, revision: number) => Promise<string>; /** For a guest (issue #94), who cannot use the assistant: the panel invites them to register instead. */ onCreateAccount?: () => void }) {
  const mobile = useSyncExternalStore(subscribeToViewport, () => window.matchMedia(mobileViewport).matches, () => false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<{ columns: DeletedList[]; batch: boolean; resolve: (confirmed: boolean) => void } | null>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  useLayoutEffect(() => {
    const dialog = drawer.current;
    if (!dialog) return;
    if (!drawerOpen && dialog.open) dialog.close();
    // A pending confirmation must stay above the assistant in the modal stack.
    if (drawerOpen && !dialog.open && !confirmation) dialog.showModal();
  }, [mobile, drawerOpen, confirmation]);
  useEffect(() => {
    if ((!mobile || drawerOpen) && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [mobile, drawerOpen, messages, busy, error]);
  const wasCollapsed = useRef(collapsed);
  useEffect(() => {
    // Reopening the desktop panel returns focus to the composer.
    if (wasCollapsed.current && !collapsed) composer.current?.focus({ preventScroll: true });
    wasCollapsed.current = collapsed;
  }, [collapsed]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft.trim() || busy || disabled) return;
    const conversation: ChatMessage[] = [...messages, { role: "user", content: draft.trim() }];
    setMessages(conversation);
    setDraft("");
    setError("");
    setBusy(true);
    const controller = new AbortController();
    pending.current = controller;
    try {
      const response = await fetch(boardId ? `/api/assistant?board=${encodeURIComponent(boardId)}` : "/api/assistant", {
        method: "POST", headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ revision, messages: boundedHistory(conversation) }),
      });
      const result = await response.json();
      // A changed board reloads; so does an ended session, which then asks to sign in again (issue #93).
      if (response.status === 409 || response.status === 401) onRefresh();
      if (!response.ok) throw new Error(result.error || "The assistant is unavailable. Try again.");
      if (!validRevision(result.revision) || result.revision !== revision) throw new Error("The board changed while I was thinking. Send your request again. No changes were made.");
      const plan = parsePlan(result);
      // The server's outline of every board at this revision; the plan is resolved against it (issue #78).
      if (!isRecord(result.workspace) || !Array.isArray(result.workspace.boards)) throw new Error("The assistant returned an invalid response. No changes were made.");
      const workspace = result.workspace as AssistantWorkspace;
      const { deletedLists } = prepareActions(workspace, plan);
      if (deletedLists.length) {
        const confirmed = await new Promise<boolean>(resolve => setConfirmation({ columns: deletedLists, batch: plan.operations.some(operation => operation.type !== "delete-list"), resolve }));
        if (controller.signal.aborted) return;
        if (!confirmed) {
          setMessages([...conversation, { role: "assistant", content: "Cancelled. No changes were made." }]);
          return;
        }
      }
      const message = await onApply(workspace, plan, result.revision);
      setMessages([...conversation, { role: "assistant", content: message }]);
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(error instanceof Error ? error.message : "Connection failed. Try again. No changes were made.");
        setDraft(conversation.at(-1)!.content);
      }
    } finally {
      setBusy(false);
      pending.current = null;
    }
  }
  function confirmDeletion(confirmed: boolean) {
    confirmation?.resolve(confirmed);
    setConfirmation(null);
    if (!mobile || drawerOpen) composer.current?.focus({ preventScroll: true });
  }
  const chat = <>
      <header className="assistant-heading">
        <span className="assistant-avatar" aria-hidden="true"><Bot size={25} /></span><div><h2>AI Assistant</h2></div>
        {mobile ? <button type="button" className="icon-button assistant-close" aria-label="Close assistant" onClick={onCloseDrawer}><X size={20} aria-hidden="true" /></button>
          : <button type="button" className="icon-button assistant-collapse" aria-label="Collapse assistant" aria-expanded={!collapsed} aria-controls="board-assistant" onClick={onCollapse}><PanelRightClose size={18} aria-hidden="true" /></button>}
      </header>
      {onCreateAccount ? <div className="assistant-guest">
        <span className="assistant-avatar" aria-hidden="true"><LockKeyhole size={24} /></span>
        <p className="assistant-guest-title">Create an account to use the assistant</p>
        <p>It creates, moves and organizes cards for you. Free with an account; your demo boards come with you.</p>
        <button type="button" className="primary-button" onClick={onCreateAccount}>Create account</button>
      </div> : <>
      <p className="assistant-context">Create, edit, or move cards. Create, rename, or delete lists. List deletion always asks for confirmation.</p>
      <div ref={log} className="assistant-log" role="log" aria-label="Assistant conversation" aria-live="polite">
        {!messages.length && <div className="assistant-welcome">Try asking the assistant to create a card in an existing list.</div>}
        {messages.map((message, index) => <div key={index} className={`chat-message chat-${message.role}`}><span>{message.role === "user" ? "You" : "Assistant"}</span><p>{message.content}</p></div>)}
        {busy && <p role="status" className="assistant-working">{confirmation ? "Waiting for deletion confirmation..." : "Thinking about your board..."}</p>}
      </div>
      {error && <p role="alert" className="assistant-error">{error}</p>}
      <form className="assistant-form" onSubmit={submit}>
        <label htmlFor="assistant-request">What would you like to change?</label>
        <textarea ref={composer} id="assistant-request" value={draft} maxLength={chatMessageCharacterLimit} rows={3} placeholder="Tell me what needs to happen..." onChange={event => setDraft(event.target.value)} onKeyDown={event => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          event.preventDefault();
          if (!event.repeat) event.currentTarget.form?.requestSubmit();
        }} />
        <div><button className="primary-button" disabled={busy || disabled || !draft.trim()}>Send <Send size={14} /></button></div>
      </form>
      </>}
  </>;
  const panelProps = { id: "board-assistant", className: "assistant-panel", "aria-label": "Board assistant" };
  return <>
    {mobile ? <dialog {...panelProps} ref={drawer} onCancel={event => { event.preventDefault(); onCloseDrawer(); }} onClick={event => {
      if (event.target === event.currentTarget) onCloseDrawer();
    }}>{chat}</dialog> : <section {...panelProps}>{chat}</section>}
    {confirmation && <DeleteListDialog columns={confirmation.columns} batch={confirmation.batch} onClose={() => confirmDeletion(false)} onDelete={() => confirmDeletion(true)} />}
  </>;
}
