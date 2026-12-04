"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ChevronDown, LogIn, LogOut, User, UserPlus } from "lucide-react";
import type { Account } from "./account";

/**
 * The account button at the right of the top bar (issue #93, approved in #90): the username's initial and the
 * username, which hides on phones. Its menu, under the button on desktop and a bottom sheet on phones, shows the
 * username and email, and Sign out. A guest (issue #94) sees "Guest" and Create account instead; their menu
 * creates an account or signs in, both keeping their boards.
 */
export function AccountMenu({ account, onSignOut, onCreateAccount, onSignIn }: {
  account: Account;
  onSignOut: () => void;
  onCreateAccount: () => void;
  onSignIn: () => void;
}) {
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const name = account.guest ? "Guest" : account.username!;
  function open() {
    const { bottom, right } = button.current!.getBoundingClientRect();
    setPosition({ "--menu-top": `${bottom + 8}px`, "--menu-right": `${window.innerWidth - right}px` } as CSSProperties);
  }
  function close(then?: () => void) {
    // The modal leaves first: while it is open the button is inert and cannot take focus.
    flushSync(() => setPosition(null));
    if (then) then(); else button.current?.focus();
  }
  const avatar = (large = false) => account.guest
    ? <span className={`account-initial account-guest${large ? " account-initial-large" : ""}`} aria-hidden="true"><User size={large ? 18 : 14} /></span>
    : <span className={`account-initial${large ? " account-initial-large" : ""}`} aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>;
  return <>
    <button ref={button} type="button" className={`account-toggle${account.guest ? " is-guest" : ""}`} aria-label={`Account: ${name}`} aria-haspopup="dialog" aria-expanded={!!position} onClick={open}>
      {avatar()}
      <span className="account-name" aria-hidden="true">{name}</span>
      {!account.guest && <ChevronDown size={14} strokeWidth={2.2} aria-hidden="true" />}
    </button>
    {account.guest && <button type="button" className="primary-button guest-create" onClick={onCreateAccount}>Create account</button>}
    {position && <AccountDialog style={position} title={name} avatar={avatar(true)} onClose={() => close()}
      detail={account.guest ? "Demo boards are deleted after 30 days without a visit." : account.email}>
      {account.guest ? <>
        <MenuButton icon={<UserPlus size={16} aria-hidden="true" />} label="Create account" onClick={() => close(onCreateAccount)} />
        <MenuButton icon={<LogIn size={16} aria-hidden="true" />} label="Sign in" onClick={() => close(onSignIn)} />
      </> : <SignOut onSignOut={onSignOut} />}
    </AccountDialog>}
  </>;
}

function MenuButton({ icon, label, disabled, onClick }: { icon: ReactNode; label: string; disabled?: boolean; onClick: () => void }) {
  return <button type="button" className="account-action" disabled={disabled} onClick={onClick}>{icon} {label}</button>;
}

function SignOut({ onSignOut }: { onSignOut: () => void }) {
  const [busy, setBusy] = useState(false);
  return <MenuButton icon={<LogOut size={16} aria-hidden="true" />} label="Sign out" disabled={busy} onClick={() => { setBusy(true); onSignOut(); }} />;
}

function AccountDialog({ style, title, detail, avatar, onClose, children }: { style: CSSProperties; title: string; detail: string; avatar: ReactNode; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLElement>(".account-action")?.focus();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="boards-menu account-menu" style={style} aria-labelledby="account-menu-name"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="account-summary">
      {avatar}
      <div>
        <h2 id="account-menu-name">{title}</h2>
        <span>{detail}</span>
      </div>
    </div>
    {children}
  </dialog>;
}
