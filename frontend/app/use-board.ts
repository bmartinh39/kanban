"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { BoardSnapshot } from "./board-commands";
import type { BoardCommand } from "./board-state";

/** The server no longer has the requested board (issue #77): it was deleted, or the link is wrong. */
export class MissingBoard extends Error {}

/** The session ended (issue #93): the server answered 401. */
export class SignedOut extends Error {}
/** The save would take the workspace past a usage limit (issue #96): nothing changed, so the board stays as it is. */
export class OverLimit extends Error {}
const signedOutMessage = "You have been signed out. Sign in again; a change that had not saved yet needs doing again.";

async function savedBoard(response: Response): Promise<BoardSnapshot> {
  const result = await response.json();
  if (response.status === 401) throw new SignedOut(signedOutMessage);
  if (response.status === 404) throw new MissingBoard(result.error);
  if (response.status === 403 && result.limit) throw new OverLimit(result.error);
  if (!response.ok) throw new Error(result.error || "Board storage is unavailable. Reload before trying again.");
  return result;
}

/** The board shown in the URL (`?board=<id>`); none means the default top-level board (issue #77). */
export const boardInUrl = () => new URLSearchParams(window.location.search).get("board") ?? undefined;
const query = (boardId?: string | null) => boardId ? `?board=${encodeURIComponent(boardId)}` : "";

/** Reads one board, for showing it after a transition starts. Throws `MissingBoard` on 404. */
export const fetchBoard = async (boardId?: string) => savedBoard(await fetch(`/api/board${query(boardId)}`, { cache: "no-store" }));

export function useBoard() {
  const [snapshot, setSnapshot] = useState<BoardSnapshot | null>(null);
  const current = useRef(snapshot);
  const boardId = useRef<string | undefined>(undefined);
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [available, setAvailable] = useState(false);
  const [missing, setMissing] = useState(false);
  const [signedOut, setSignedOut] = useState(false);

  const adopt = useCallback((value: BoardSnapshot) => {
    current.current = value;
    setSnapshot(value);
    setAvailable(true);
  }, []);
  const load = useCallback((signal?: AbortSignal) =>
    fetch(`/api/board${query(boardId.current)}`, { cache: "no-store", signal }).then(savedBoard).then(value => {
      if (!signal?.aborted) { adopt(value); setError(""); setNotice(""); setSignedOut(false); }
    }).catch(error => {
      if (signal?.aborted) return;
      if (error instanceof SignedOut) setSignedOut(true);
      else if (error instanceof MissingBoard) {
        current.current = null;
        setSnapshot(null);
        setMissing(true);
      } else setError("Could not load the saved board. Check your connection and retry.");
    }).finally(() => { if (!signal?.aborted) setLoading(false); }), [adopt]);
  useEffect(() => {
    const controller = new AbortController();
    boardId.current = boardInUrl();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  /** Shows another board, already fetched with `fetchBoard`, or loads it. Never call while a save is pending. */
  const show = useCallback((id: string | undefined, value?: BoardSnapshot) => {
    boardId.current = id;
    setMissing(false);
    setError("");
    setNotice("");
    if (value) return adopt(value);
    setLoading(true);
    setAvailable(false);
    void load();
  }, [adopt, load]);

  /**
   * Saves to the board in view, or to `target`, which then becomes the board in view; `null` is the first
   * top-level board, for deleting the board in view (issue #13). A `quiet` save is for callers that show its error
   * themselves, such as forms: the board only reports it when the board itself needs attention.
   */
  async function save(actions: BoardCommand[], expectedRevision = current.current?.revision, target: string | null | undefined = boardId.current, { quiet = false } = {}) {
    if (pending.current) throw new Error("A board change is still saving. Wait and try again.");
    if (!available || expectedRevision === undefined) throw new Error("Reload the saved board before making changes.");
    if (current.current?.revision !== expectedRevision) throw new Error("The board changed while I was thinking. Send your request again. No changes were made.");
    if (!actions.length) return;
    pending.current = true;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      adopt(await savedBoard(await fetch(`/api/board/actions${query(target)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: expectedRevision, actions }),
      })));
      boardId.current = target ?? undefined;
    } catch (error) {
      // A network failure (TypeError) leaves the outcome unknown; HTTP errors carry the server's reason.
      const message = error instanceof Error && !(error instanceof TypeError) ? error.message : "The save could not be confirmed. Reload to check the saved board.";
      // A refused limit changed nothing and the board stays usable: no reload, and no error status (issue #96).
      if (error instanceof OverLimit) {
        if (!quiet) setNotice(message);
        throw error;
      }
      setAvailable(false);
      let readBack = false;
      // Signed out: nothing was saved, and nothing is replayed after signing in again; the board reloads then.
      if (error instanceof SignedOut) setSignedOut(true);
      // A connection can fail after a commit. Read back state; never silently replay a write.
      else try { adopt(await fetchBoard(boardId.current)); readBack = true; } catch { /* Explicit retry stays available. */ }
      // Once the board is read back, a quiet caller's own message is enough; otherwise the board offers a reload.
      if (!quiet || !readBack) setError(message);
      throw new Error(message);
    } finally { pending.current = false; setSaving(false); }
  }
  return { snapshot, current, saving, loading, error, notice, available, missing, signedOut, show, load: () => { setLoading(true); setAvailable(false); return load(); }, save };
}
