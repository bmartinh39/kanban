import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { admin, anonymous, username } from "better-auth/plugins";
import type Database from "better-sqlite3";
import nodemailer from "nodemailer";
import { HttpError } from "./board-http";
import { getDatabase } from "./db";
import { addDummyBoard, moveWorkspace } from "./db/repository";
import { devAutoSignIn, devUser } from "./dev-sign-in";

const day = 24 * 60 * 60;
// Attempts allowed per client address and window (seconds); the fifteen-minute windows match the approved error copy (#90).
const attemptLimits = {
  // Guest demos (issue #94): a few per address, so a demo cannot be used to fill the database. The first matching
  // rule applies, so this one comes before "/sign-in/*".
  "/sign-in/anonymous": { window: 60 * 60, max: 5 },
  "/sign-in/*": { window: 15 * 60, max: 10 },
  "/sign-up/*": { window: 60 * 60, max: 10 },
  "/request-password-reset": { window: 15 * 60, max: 3 },
  "/reset-password/*": { window: 15 * 60, max: 10 },
};
/** Guests at once, across all addresses (issue #94); expired guests are deleted daily (see guests.ts). */
export const guestLimit = 1000;

/** Google sign-in (issue #95) is offered only when both credentials are set. */
export function googleCredentials(env: Record<string, string | undefined> = process.env) {
  const clientId = env.GOOGLE_CLIENT_ID, clientSecret = env.GOOGLE_CLIENT_SECRET;
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** A free username for an account made through Google: the email's name, then a number if it is taken. */
export function usernameFor(db: Database.Database, email: string) {
  const name = email.split("@")[0].toLowerCase().replace(/[^a-z0-9_.]/g, "").slice(0, 26);
  const base = name.length < 3 ? `user${name}` : name;
  const taken = db.prepare(`SELECT 1 FROM "user" WHERE username = ?`);
  for (let number = 1; ; number++) {
    const candidate = number === 1 ? base : `${base}${number}`;
    if (!taken.get(candidate)) return candidate;
  }
}

/** Accounts and sessions (issue #91): Better Auth on the app's SQLite database, tables from migration 8. */
export function createAuth(db: Database.Database) {
  const google = googleCredentials();
  return betterAuth({
    database: db,
    telemetry: { enabled: false },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      // Not awaited, so the response time does not reveal whether the account exists.
      sendResetPassword: async ({ user, url }) => { void sendResetLink(user.email, url); },
    },
    // Sessions live in the database and are checked on every request, so sign-out takes effect at once.
    // Signing in with rememberMe: false keeps the cookie only until the browser closes.
    session: { expiresIn: 30 * day, updateAge: day },
    // Cookies are httpOnly and SameSite=Lax by default; production also marks them Secure.
    advanced: { useSecureCookies: process.env.NODE_ENV === "production" },
    rateLimit: { enabled: true, customRules: attemptLimits },
    ...(google && { socialProviders: { google: { ...google, prompt: "select_account" as const } } }),
    // Google links to an account with the same email only when Google has verified it (issue #95). Password accounts
    // never verify their email here, so the local check is off; Google is not trusted for unverified emails.
    account: { accountLinking: { requireLocalEmailVerified: false } },
    user: {
      // An unverified Google email never signs in, links or creates an account.
      validateUserInfo: ({ user, source }) => {
        if (source.method === "oauth" && !user.emailVerified) return { error: "email_not_verified", errorDescription: "Google has not verified this email." };
      },
    },
    databaseHooks: {
      user: {
        create: {
          // Accounts made through Google need a username like every other account; guests have none.
          before: async user => {
            if (user.username || user.isAnonymous) return;
            const username = usernameFor(db, user.email);
            return { data: { ...user, username, displayUsername: username } };
          },
        },
      },
      account: {
        create: {
          // Google linking to an account whose email was never confirmed proves who owns it, so it takes the account
          // over: the password and every other session go, in case someone registered with another person's email.
          // An account Google creates has a confirmed email and no password.
          after: async account => {
            if (account.providerId !== "google") return;
            const { emailVerified } = db.prepare(`SELECT "emailVerified" FROM "user" WHERE id = ?`).get(account.userId) as { emailVerified: number };
            if (emailVerified) return;
            db.prepare(`DELETE FROM account WHERE "userId" = ? AND "providerId" = 'credential'`).run(account.userId);
            db.prepare(`DELETE FROM session WHERE "userId" = ?`).run(account.userId);
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async ctx => {
        if (ctx.path !== "/sign-in/anonymous") return;
        const { count } = db.prepare(`SELECT count(*) AS count FROM "user" WHERE "isAnonymous" = 1`).get() as { count: number };
        if (count >= guestLimit) throw new APIError("SERVICE_UNAVAILABLE", { message: "The demo is full right now. Create an account instead.", code: "DEMO_FULL" });
      }),
    },
    plugins: [username(), admin(), anonymous({
      // Registering or signing in as a guest keeps the guest's boards (issue #94); the guest account is then deleted.
      onLinkAccount: ({ anonymousUser, newUser }) => moveWorkspace(db, anonymousUser.user.id, newUser.user.id),
    })],
  });
}

export type Auth = ReturnType<typeof createAuth>;
export type User = Auth["$Infer"]["Session"]["user"];

async function sendResetLink(to: string, url: string) {
  if (!process.env.SMTP_URL) {
    if (process.env.NODE_ENV === "production") console.error("Password reset email not sent: SMTP_URL is not set.");
    else console.info(`Password reset link for ${to}: ${url}`);
    return;
  }
  try {
    await nodemailer.createTransport(process.env.SMTP_URL).sendMail({
      from: process.env.EMAIL_FROM,
      to,
      subject: "Reset your Forma password",
      text: `Set a new password for your Forma account:\n\n${url}\n\nThe link works once, for 1 hour. If you did not ask for it, ignore this email.`,
    });
  } catch {
    // The transport error can carry server details; keep them out of the log.
    console.error("Password reset email could not be sent.");
  }
}

let auth: Auth | undefined;
export const getAuth = () => auth ??= createAuth(getDatabase());

const devUsers = new WeakMap<Auth, Promise<User>>();

async function signedInDevUser(instance: Auth) {
  const context = await instance.$context;
  const found = await context.internalAdapter.findUserByEmail(devUser.email);
  if (found) return found.user as User;
  const { user } = await instance.api.signUpEmail({ body: devUser });
  // Unlike every other new account, the dev user starts with the dummy board (issue #92).
  addDummyBoard(getDatabase(), user.id);
  return user as User;
}

export async function currentUser(request: Request, instance = getAuth()): Promise<User | null> {
  const session = await instance.api.getSession({ headers: request.headers });
  if (session) return session.user;
  if (!devAutoSignIn()) return null;
  // One lookup per server, so concurrent first requests do not both create the user.
  if (!devUsers.has(instance)) devUsers.set(instance, signedInDevUser(instance));
  return devUsers.get(instance)!;
}

export async function requireUser(request: Request | undefined, instance?: Auth) {
  const user = request && await currentUser(request, instance);
  if (!user) throw new HttpError(401, "Sign in to continue.");
  return user;
}

/** For admin-only routes: 401 when signed out, 403 for other users. */
export async function requireAdmin(request: Request | undefined, instance?: Auth) {
  const user = await requireUser(request, instance);
  if (user.role !== "admin") throw new HttpError(403, "Only an administrator can do this.");
  return user;
}
