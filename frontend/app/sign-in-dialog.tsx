"use client";

import { useEffect, useEffectEvent, useRef, useState, type FormEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { authClient, fetchAccount, type Account } from "./account";

/**
 * The account screens approved in #90 (design 1A): one modal over the page, a bottom sheet on phones. Signed out it
 * cannot be dismissed; signing in closes it. A guest (issue #94) opens it from the board to register or sign in,
 * keeping their boards, and can close it. Sign-in and reset never say whether an account exists; registering does.
 */
export type AuthScreen = "sign-in" | "register" | "forgot" | "sent" | "new-password" | "invalid-link" | "expired";

type AuthError = { status: number; code?: string; message?: string; retryAfter: number };
type Options = { onError: (context: { response: Response }) => void };

const unreachable = "Could not reach Forma. Check your connection and try again.";
const minutes = (seconds: number) => Math.max(1, Math.ceil(seconds / 60));

/** Runs one Better Auth call; returns its error, if any, with the attempt limit's wait in seconds. */
async function attempt(run: (fetchOptions: Options) => Promise<{ error: Omit<AuthError, "retryAfter"> | null }>): Promise<AuthError | null> {
  let retryAfter = 0;
  try {
    const { error } = await run({ onError: ({ response }) => { retryAfter = Number(response.headers.get("x-retry-after")) || 0; } });
    return error && { ...error, retryAfter };
  } catch { return { status: 0, retryAfter }; }
}

/** Opening, or moving to another screen (not by its tab), puts focus on its first field or action. */
const focusFirstField = (dialog: HTMLDialogElement) => dialog.querySelector<HTMLElement>(".auth-body input, .auth-body .primary-button")?.focus();

export function SignInDialog({ initial, resetToken, guest = false, googleError, onSignedIn, onClose }: {
  initial: AuthScreen;
  resetToken?: string;
  /** The error code Google sign-in came back with (issue #95). */
  googleError?: string;
  /** Opened by a guest, whose boards come along. */
  guest?: boolean;
  onSignedIn: (account: Account) => void;
  /** Makes the dialog closable. */
  onClose?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [screen, setScreen] = useState(initial);
  const [email, setEmail] = useState("");
  const [google, setGoogle] = useState(false);
  const focusFirst = useRef(false);
  useEffect(() => {
    let current = true;
    fetch("/api/account/providers", { cache: "no-store" }).then(response => response.json())
      .then(providers => { if (current) setGoogle(providers.google); }, () => {});
    return () => { current = false; };
  }, []);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    focusFirstField(element);
    return () => element.close();
  }, []);
  useEffect(() => {
    if (!focusFirst.current) return;
    focusFirst.current = false;
    focusFirstField(dialog.current!);
  }, [screen]);
  const go = (next: AuthScreen) => { focusFirst.current = true; setScreen(next); };
  async function signedIn() {
    const account = await fetchAccount().catch(() => null);
    if (!account) return unreachable;
    onSignedIn(account);
    return null;
  }
  const tabs = screen === "sign-in" || screen === "register";
  return <dialog ref={dialog} className="auth-dialog" aria-labelledby="auth-title" onCancel={event => { event.preventDefault(); onClose?.(); }}>
    <span className="auth-handle" aria-hidden="true" />
    {onClose && <button type="button" className="icon-button dialog-close" aria-label="Close" onClick={onClose}><X size={20} aria-hidden="true" /></button>}
    <div className="brand auth-brand" aria-hidden="true">
      <span className="brand-mark"><span /><span /><span /><span /></span>forma<span className="brand-period">.</span>
    </div>
    {tabs && <Heading title={screen === "sign-in" ? "Welcome back" : "Create your account"}>{screen === "sign-in" && (guest ? "Your demo boards come with you." : "Sign in to see your boards.")}</Heading>}
    {tabs && <div role="tablist" aria-label="Account" className="auth-tabs">
      {(["sign-in", "register"] as const).map(tab => <button key={tab} type="button" role="tab" id={`auth-tab-${tab}`} aria-controls="auth-panel"
        aria-selected={screen === tab} tabIndex={screen === tab ? 0 : -1} onClick={() => setScreen(tab)}
        onKeyDown={event => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          const other = tab === "sign-in" ? "register" : "sign-in";
          setScreen(other);
          document.getElementById(`auth-tab-${other}`)?.focus();
        }}>
        {tab === "sign-in" ? "Sign in" : "Create account"}
      </button>)}
    </div>}
    <div className="auth-body" {...(tabs && { role: "tabpanel", id: "auth-panel", "aria-labelledby": `auth-tab-${screen}` })}>
      {screen === "sign-in" && <SignIn onForgot={() => go("forgot")} onSignedIn={signedIn} />}
      {screen === "register" && <Register guest={guest} onSignIn={() => go("sign-in")} onForgot={() => go("forgot")} onSignedIn={signedIn} />}
      {screen === "forgot" && <Forgot email={email} onBack={() => go("sign-in")} onSent={sent => { setEmail(sent); go("sent"); }} />}
      {screen === "sent" && <Notice title="Check your email" action="Back to sign in" onAction={() => go("sign-in")}>
        If an account uses <strong>{email}</strong>, a link is on its way. It works once, for 1 hour.
      </Notice>}
      {screen === "new-password" && <NewPassword token={resetToken!} onInvalid={() => go("invalid-link")} onSignedIn={signedIn} />}
      {screen === "invalid-link" && <Notice title="This link no longer works" action="Send a new link" onAction={() => go("forgot")} back={() => go("sign-in")}>
        Reset links work once, for 1 hour. Ask for a new one to set your password.
      </Notice>}
      {screen === "expired" && <Notice title="You have been signed out" action="Sign in again" onAction={() => go("sign-in")}>
        Your session ended. Everything saved before now is safe. Sign in again to keep working; a change that had not saved yet needs doing again.
      </Notice>}
    </div>
    {tabs && (google || !guest && screen === "sign-in") && <div className="auth-demo">
      <p className="auth-divider" aria-hidden="true">or</p>
      {google && <Google error={googleError} />}
      {screen === "sign-in" && !guest && <Demo onSignedIn={signedIn} />}
    </div>}
  </dialog>;
}

/** "Try the demo" (issue #94): a guest account with an empty workspace, deleted after 30 days without a visit. */
function Demo({ onSignedIn }: { onSignedIn: () => Promise<string | null> }) {
  const [error, setError] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);
  async function start() {
    setBusy(true);
    const failed = await attempt(fetchOptions => authClient.signIn.anonymous({ fetchOptions }));
    if (!failed) setError(await onSignedIn());
    else if (failed.status === 429) setError(`Too many demos from this address. Try again in ${minutes(failed.retryAfter || 60 * 60)} minutes, or create an account.`);
    else setError(failed.status === 503 ? "The demo is full right now. Create an account instead." : unreachable);
    setBusy(false);
  }
  return <>
    {error && <Alert>{error}</Alert>}
    <button type="button" className="auth-demo-button" disabled={busy} onClick={() => void start()}>Try the demo without an account</button>
    <p className="auth-note">Demo boards are deleted after 30 days without a visit.</p>
  </>;
}

const googleErrors: Record<string, string | undefined> = {
  // Cancelled at Google: nothing to explain.
  access_denied: undefined,
  email_not_verified: "Google has not verified the email on that account, so it cannot sign in to Forma.",
  account_not_linked: "Google has not verified the email on that account, so it cannot sign in to Forma.",
};

/**
 * "Continue with Google" (issue #95): the page goes to Google and comes back to the same address, signed in, or with
 * `?error=`. A guest's boards come along, as when registering.
 */
function Google({ error: returned }: { error?: string }) {
  const [error, setError] = useState<ReactNode>(returned && (returned in googleErrors ? googleErrors[returned] : "Could not sign in with Google. Try again, or use your username and password."));
  const [busy, setBusy] = useState(false);
  async function start() {
    setBusy(true);
    const here = window.location.pathname + window.location.search;
    const failed = await attempt(fetchOptions => authClient.signIn.social({ provider: "google", callbackURL: here, errorCallbackURL: here, fetchOptions }));
    if (!failed) return;
    setError(failed.status === 429 ? `Too many attempts. Try again in ${minutes(failed.retryAfter || 15 * 60)} minutes.` : unreachable);
    setBusy(false);
  }
  return <>
    {error && <Alert>{error}</Alert>}
    <button type="button" className="auth-google-button" disabled={busy} onClick={() => void start()}>
      <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
        <path fill="#ea4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
        <path fill="#4285f4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
        <path fill="#fbbc05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
        <path fill="#34a853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
      </svg>
      Continue with Google
    </button>
  </>;
}

function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="auth-heading">
    <h1 id="auth-title">{title}</h1>
    {children && <p>{children}</p>}
  </div>;
}

function Notice({ title, action, onAction, back, children }: { title: string; action: string; onAction: () => void; back?: () => void; children: ReactNode }) {
  return <>
    <Heading title={title} />
    <p className="auth-text" role="status">{children}</p>
    <button type="button" className="primary-button auth-submit" onClick={onAction}>{action}</button>
    {back && <button type="button" className="auth-link" onClick={back}>Back to sign in</button>}
  </>;
}

function Alert({ children }: { children: ReactNode }) {
  return <p role="alert" className="auth-alert">{children}</p>;
}

/** Locks a form's submit button until the attempt limit's wait is over. */
function useLock() {
  const [locked, setLocked] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [locked, (seconds: number) => {
    setLocked(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setLocked(false), seconds * 1000);
  }] as const;
}

function SignIn({ onForgot, onSignedIn }: { onForgot: () => void; onSignedIn: () => Promise<string | null> }) {
  const [error, setError] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);
  const [locked, lock] = useLock();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const identifier = String(form.get("identifier")).trim();
    const password = String(form.get("password"));
    const rememberMe = form.get("remember") === "on";
    setBusy(true);
    const failed = await attempt(fetchOptions => identifier.includes("@")
      ? authClient.signIn.email({ email: identifier, password, rememberMe, fetchOptions })
      : authClient.signIn.username({ username: identifier, password, rememberMe, fetchOptions }));
    if (!failed) setError(await onSignedIn());
    else if (failed.status === 429) {
      lock(failed.retryAfter || 15 * 60);
      setError(`Too many attempts. Try again in ${minutes(failed.retryAfter || 15 * 60)} minutes, or reset your password.`);
    } else setError(failed.status === 401 ? "That username or password is not right. Check both and try again." : unreachable);
    setBusy(false);
  }
  return <form className="auth-form" onSubmit={submit}>
    <div className="auth-field">
      <label htmlFor="auth-identifier">Username or email</label>
      <input id="auth-identifier" name="identifier" autoComplete="username" required autoCapitalize="none" spellCheck={false} />
    </div>
    <div className="auth-field">
      <div className="auth-label-row"><label htmlFor="auth-password">Password</label><button type="button" className="auth-link" onClick={onForgot}>Forgot password?</button></div>
      <input id="auth-password" name="password" type="password" autoComplete="current-password" required />
    </div>
    <label className="auth-check"><input type="checkbox" name="remember" defaultChecked />Keep me signed in for 30 days</label>
    {error && <Alert>{error}</Alert>}
    {locked ? <div className="auth-locked">
      <button type="submit" className="primary-button" disabled>Sign in</button>
      <button type="button" className="secondary-button" onClick={onForgot}>Reset password</button>
    </div> : <button type="submit" className="primary-button auth-submit" disabled={busy}>Sign in</button>}
  </form>;
}

function Register({ guest, onSignIn, onForgot, onSignedIn }: { guest: boolean; onSignIn: () => void; onForgot: () => void; onSignedIn: () => Promise<string | null> }) {
  const [error, setError] = useState<ReactNode>(null);
  const [field, setField] = useState<{ username?: string; email?: boolean }>({});
  const [busy, setBusy] = useState(false);
  const [locked, lock] = useLock();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const username = String(form.get("username")).trim();
    setBusy(true);
    setField({});
    setError(null);
    const failed = await attempt(fetchOptions => authClient.signUp.email({
      username, name: username, email: String(form.get("email")).trim(), password: String(form.get("password")), fetchOptions,
    }));
    if (!failed) setError(await onSignedIn());
    else if (failed.code === "USERNAME_IS_ALREADY_TAKEN") setField({ username: "This username is taken. Try another." });
    else if (failed.code?.startsWith("USERNAME") || failed.code === "INVALID_USERNAME") setField({ username: "Use 3 to 30 letters, numbers, dots and underscores." });
    else if (failed.code?.startsWith("USER_ALREADY_EXISTS")) setField({ email: true });
    else if (failed.status === 429) {
      lock(failed.retryAfter || 60 * 60);
      setError(`Too many attempts. Try again in ${minutes(failed.retryAfter || 60 * 60)} minutes.`);
    } else setError(failed.status === 400 ? "Check the email and password, then try again." : unreachable);
    setBusy(false);
  }
  return <form className="auth-form" onSubmit={submit}>
    <div className="auth-field">
      <label htmlFor="auth-username">Username</label>
      <input id="auth-username" name="username" autoComplete="username" required minLength={3} maxLength={30} pattern="[A-Za-z0-9_.]+"
        autoCapitalize="none" spellCheck={false} aria-invalid={!!field.username} aria-describedby="auth-username-note" onInput={() => setField({ ...field, username: undefined })} />
      <span id="auth-username-note" className={field.username ? "auth-field-error" : "auth-note"}>{field.username ?? "Letters, numbers, dots and underscores. Shown to you only."}</span>
    </div>
    <div className="auth-field">
      <label htmlFor="auth-email">Email</label>
      <input id="auth-email" name="email" type="email" autoComplete="email" required aria-invalid={!!field.email} aria-describedby="auth-email-note"
        onInput={() => setField({ ...field, email: false })} />
      <span id="auth-email-note" className={field.email ? "auth-field-error" : "auth-note"}>{field.email
        ? <>This email already has an account. <button type="button" className="auth-link" onClick={onSignIn}>Sign in</button> or <button type="button" className="auth-link" onClick={onForgot}>reset the password</button>.</>
        : "Only for signing in and resetting your password."}</span>
    </div>
    <div className="auth-field">
      <label htmlFor="auth-new-password">Password</label>
      <input id="auth-new-password" name="password" type="password" autoComplete="new-password" required minLength={8} maxLength={128} aria-describedby="auth-password-note" />
      <span id="auth-password-note" className="auth-note">At least 8 characters.</span>
    </div>
    {error && <Alert>{error}</Alert>}
    <button type="submit" className="primary-button auth-submit" disabled={busy || locked}>Create account</button>
    {guest && <p className="auth-note auth-centered">Using the demo? Your boards come with you.</p>}
  </form>;
}

function Forgot({ email, onBack, onSent }: { email: string; onBack: () => void; onSent: (email: string) => void }) {
  const [error, setError] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = String(new FormData(event.currentTarget).get("email")).trim();
    setBusy(true);
    // The link comes back to the board page, which then asks for the new password.
    const failed = await attempt(fetchOptions => authClient.requestPasswordReset({ email: address, redirectTo: "/", fetchOptions }));
    setBusy(false);
    if (!failed) return onSent(address);
    setError(failed.status === 429 ? `Too many attempts. Try again in ${minutes(failed.retryAfter || 15 * 60)} minutes.` : unreachable);
  }
  return <form className="auth-form" onSubmit={submit}>
    <Heading title="Forgot your password?" />
    <p className="auth-text">Enter the email on your account and we will send a link to set a new password.</p>
    <div className="auth-field">
      <label htmlFor="auth-reset-email">Email</label>
      <input id="auth-reset-email" name="email" type="email" autoComplete="email" required defaultValue={email} />
    </div>
    {error && <Alert>{error}</Alert>}
    <button type="submit" className="primary-button auth-submit" disabled={busy}>Send reset link</button>
    <button type="button" className="auth-link" onClick={onBack}>Back to sign in</button>
  </form>;
}

function NewPassword({ token, onInvalid, onSignedIn }: { token: string; onInvalid: () => void; onSignedIn: () => Promise<string | null> }) {
  const [username, setUsername] = useState<string | null>(null);
  const [error, setError] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);
  const invalid = useEffectEvent(onInvalid);
  useEffect(() => {
    let current = true;
    fetch(`/api/account/reset?token=${encodeURIComponent(token)}`, { cache: "no-store" }).then(async response => {
      if (!current) return;
      if (response.ok) setUsername((await response.json()).username);
      else if (response.status === 404) invalid();
      else setError(unreachable);
    }).catch(() => { if (current) setError(unreachable); });
    return () => { current = false; };
  }, [token]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get("password"));
    setBusy(true);
    const failed = await attempt(fetchOptions => authClient.resetPassword({ newPassword: password, token, fetchOptions }));
    if (failed?.code === "INVALID_TOKEN") return onInvalid();
    if (failed) {
      setBusy(false);
      return setError(failed.status === 429 ? `Too many attempts. Try again in ${minutes(failed.retryAfter || 15 * 60)} minutes.` : unreachable);
    }
    // Resetting signs out every session, so sign in with the new password.
    const signIn = await attempt(fetchOptions => authClient.signIn.username({ username: username!, password, rememberMe: true, fetchOptions }));
    setError(signIn ? "Your password is set. Sign in with it to continue." : await onSignedIn());
    setBusy(false);
  }
  return <form className="auth-form" onSubmit={submit}>
    <Heading title="Set a new password">{username && <>For <strong>{username}</strong></>}</Heading>
    <div className="auth-field">
      <label htmlFor="auth-reset-password">New password</label>
      <input id="auth-reset-password" name="password" type="password" autoComplete="new-password" required minLength={8} maxLength={128} aria-describedby="auth-reset-note" />
      <span id="auth-reset-note" className="auth-note">At least 8 characters. Signs you out on every other device.</span>
    </div>
    {error && <Alert>{error}</Alert>}
    <button type="submit" className="primary-button auth-submit" disabled={busy || !username}>Set password and sign in</button>
  </form>;
}
