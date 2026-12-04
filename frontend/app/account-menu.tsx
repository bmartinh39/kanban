"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { ChevronDown, LogOut } from "lucide-react";
import type { Account } from "./account";

/**
 * The account button at the right of the top bar (issue #93, approved in #90): the username's initial and the
 * username, which hides on phones. Its menu, under the button on desktop and a bottom sheet on phones, shows the
 * username and email, and Sign out.
 */
export function AccountMenu({ account, onSignOut }: { account: Account; onSignOut: () => void }) {
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const initial = account.username.slice(0, 1).toUpperCase();
  function open() {
    const { bottom, right } = button.current!.getBoundingClientRect();
    setPosition({ "--menu-top": `${bottom + 8}px`, "--menu-right": `${window.innerWidth - right}px` } as CSSProperties);
  }
  function close() {
    // The modal leaves first: while it is open the button is inert and cannot take focus.
    flushSync(() => setPosition(null));
    button.current?.focus();
  }
  return <>
    <button ref={button} type="button" className="account-toggle" aria-label={`Account: ${account.username}`} aria-haspopup="dialog" aria-expanded={!!position} onClick={open}>
      <span className="account-initial" aria-hidden="true">{initial}</span>
      <span className="account-name" aria-hidden="true">{account.username}</span>
      <ChevronDown size={14} strokeWidth={2.2} aria-hidden="true" />
    </button>
    {position && <AccountDialog style={position} account={account} initial={initial} onClose={close} onSignOut={onSignOut} />}
  </>;
}

function AccountDialog({ style, account, initial, onClose, onSignOut }: { style: CSSProperties; account: Account; initial: string; onClose: () => void; onSignOut: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLElement>(".account-sign-out")?.focus();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="boards-menu account-menu" style={style} aria-labelledby="account-menu-name"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="account-summary">
      <span className="account-initial account-initial-large" aria-hidden="true">{initial}</span>
      <div>
        <h2 id="account-menu-name">{account.username}</h2>
        <span>{account.email}</span>
      </div>
    </div>
    <button type="button" className="account-sign-out" disabled={busy} onClick={() => { setBusy(true); onSignOut(); }}>
      <LogOut size={16} aria-hidden="true" /> Sign out
    </button>
  </dialog>;
}
