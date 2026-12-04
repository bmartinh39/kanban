import { betterAuth } from "better-auth";
import { admin, username } from "better-auth/plugins";
import type Database from "better-sqlite3";
import nodemailer from "nodemailer";
import { HttpError } from "./board-http";
import { getDatabase } from "./db";
import { addDummyBoard } from "./db/repository";
import { devAutoSignIn, devUser } from "./dev-sign-in";

const day = 24 * 60 * 60;
// Attempts allowed per client address and window (seconds); the fifteen-minute windows match the approved error copy (#90).
const attemptLimits = {
  "/sign-in/*": { window: 15 * 60, max: 10 },
  "/sign-up/*": { window: 60 * 60, max: 10 },
  "/request-password-reset": { window: 15 * 60, max: 3 },
  "/reset-password/*": { window: 15 * 60, max: 10 },
};

/** Accounts and sessions (issue #91): Better Auth on the app's SQLite database, tables from migration 8. */
export function createAuth(db: Database.Database) {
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
    plugins: [username(), admin()],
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
