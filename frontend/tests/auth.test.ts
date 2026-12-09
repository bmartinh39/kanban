import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { getMigrations } from "better-auth/db/migration";
import nodemailer from "nodemailer";
import { openDatabase } from "../app/server/db/connection";
import { boardRepository } from "../app/server/db/repository";
import { getAuth, requireAdmin, requireUser } from "../app/server/auth";
import { devAutoSignIn, devUser } from "../app/server/dev-sign-in";
import { initialBoard } from "../app/board-state";
import { GET as readBoard } from "../app/api/board/route";
import { POST as saveActions } from "../app/api/board/actions/route";
import { POST as askAssistant } from "../app/api/assistant/route";
import { GET as authGet, POST as authPost } from "../app/api/auth/[...all]/route";
import { deleteExpiredGuests } from "../app/server/guests";
import { guestLimit } from "../app/server/auth";
import { GET as readAccount } from "../app/api/account/route";
import { GET as readResetLink } from "../app/api/account/reset/route";

vi.mock("server-only", () => ({}));
vi.mock("nodemailer", () => ({ default: { createTransport: vi.fn() } }));
// One temporary database for the file: getAuth() keeps the first connection, like a server process.
const db = openDatabase(":memory:", true);
vi.mock("../app/server/db", () => ({ getDatabase: () => db, getBoardRepository: (user: { id: string }) => boardRepository(db, user.id) }));

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
afterAll(() => db.close());

// Attempt limits count per client address, so each test uses its own.
let address = 0;
const nextAddress = () => `203.0.113.${++address}`;

function auth(path: string, body: unknown, { ip = nextAddress(), cookie = "" } = {}) {
  return authPost(new Request(`http://localhost/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost", "x-forwarded-for": ip, cookie },
    body: JSON.stringify(body),
  }));
}
const cookieOf = (response: Response) => response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
const withCookie = (cookie: string, url = "http://localhost/api/board") => new Request(url, { headers: { cookie } });

let accounts = 0;
async function register(extra: Record<string, unknown> = {}) {
  const name = `person${++accounts}`;
  const account = { name, username: name, email: `${name}@example.com`, password: "correct horse", ...extra };
  const response = await auth("/sign-up/email", account);
  expect(response.status).toBe(200);
  return { ...account, cookie: cookieOf(response) };
}
const signIn = (username: string, password: string, extra = {}, ip?: string) => auth("/sign-in/username", { username, password, ...extra }, { ip });

/** The reset link the development log shows; the token is its last path segment. */
async function resetToken(email: string) {
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  expect((await auth("/request-password-reset", { email, redirectTo: "/reset" })).status).toBe(200);
  await vi.waitFor(() => expect(log).toHaveBeenCalled());
  return new URL(String(log.mock.calls[0][0]).split(": ")[1]).pathname.split("/").at(-1)!;
}

describe("accounts and sessions", () => {
  it("has exactly the schema Better Auth expects, from the numbered migrations", async () => {
    const { toBeCreated, toBeAdded } = await getMigrations(getAuth().options);
    expect(toBeCreated).toEqual([]);
    expect(toBeAdded).toEqual([]);
  });

  it("stores only a password hash and signs in by username or email", async () => {
    const person = await register();
    const stored = db.prepare(`SELECT password FROM account JOIN "user" ON "user".id = account."userId" WHERE username = ?`).get(person.username) as { password: string };
    expect(stored.password).not.toContain(person.password);
    expect(stored.password).toMatch(/^[0-9a-f]+:[0-9a-f]+$/);
    expect((await signIn(person.username, person.password)).status).toBe(200);
    expect((await auth("/sign-in/email", { email: person.email, password: person.password })).status).toBe(200);
    expect((await signIn(person.username, "wrong password")).status).toBe(401);
  });

  it("rejects short passwords and taken usernames or emails", async () => {
    expect((await auth("/sign-up/email", { name: "short", username: "short", email: "short@example.com", password: "seven77" })).status).toBe(400);
    const person = await register();
    expect((await auth("/sign-up/email", { name: "x", username: person.username, email: "other@example.com", password: "long enough" })).status).toBe(400);
    expect((await auth("/sign-up/email", { name: "x", username: "someone_else", email: person.email, password: "long enough" })).status).toBe(422);
  });

  it("sends an httpOnly SameSite=Lax session cookie that lasts 30 days, or the browser session without remember me", async () => {
    const person = await register();
    const remembered = (await signIn(person.username, person.password)).headers.getSetCookie().find(value => value.includes("session_token"))!;
    expect(remembered).toMatch(/HttpOnly/i);
    expect(remembered).toMatch(/SameSite=Lax/i);
    expect(Number(/Max-Age=(\d+)/.exec(remembered)![1])).toBe(30 * 24 * 60 * 60);
    const forgotten = (await signIn(person.username, person.password, { rememberMe: false })).headers.getSetCookie().find(value => value.includes("session_token"))!;
    expect(forgotten).not.toMatch(/Max-Age|Expires/i);
  });

  it("marks the session cookie Secure in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BETTER_AUTH_SECRET", "a-test-secret-that-is-long-enough-0123456789");
    const { createAuth } = await import("../app/server/auth");
    const response = await createAuth(db).handler(new Request("http://localhost/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost", "x-forwarded-for": nextAddress() },
      body: JSON.stringify({ name: "secure", username: "secure", email: "secure@example.com", password: "long enough" }),
    }));
    expect(response.headers.getSetCookie().find(value => value.includes("session_token"))).toMatch(/^__Secure-.*; Secure/i);
  });

  it("ends a session at sign-out and when it expires", async () => {
    const person = await register();
    expect((await requireUser(withCookie(person.cookie))).username).toBe(person.username);
    expect((await auth("/sign-out", {}, { cookie: person.cookie })).status).toBe(200);
    await expect(requireUser(withCookie(person.cookie))).rejects.toMatchObject({ status: 401 });

    const later = cookieOf(await signIn(person.username, person.password));
    expect((await requireUser(withCookie(later))).username).toBe(person.username);
    db.prepare(`UPDATE session SET "expiresAt" = ? WHERE "userId" = (SELECT id FROM "user" WHERE username = ?)`).run(new Date(Date.now() - 1000).toISOString(), person.username);
    await expect(requireUser(withCookie(later))).rejects.toMatchObject({ status: 401 });
  });

  it("answers 401 on the board and assistant APIs without a valid session", async () => {
    const save = (cookie: string) => saveActions(new Request("http://localhost/api/board/actions", { method: "POST", headers: { cookie, origin: "http://localhost" }, body: JSON.stringify({ revision: 0, actions: [] }) }));
    const ask = (cookie: string) => askAssistant(new Request("http://localhost/api/assistant", { method: "POST", headers: { cookie, origin: "http://localhost" }, body: JSON.stringify({ revision: 0, messages: [{ role: "user", content: "Hi" }] }) }));
    for (const cookie of ["", "better-auth.session_token=forged.value"]) {
      for (const response of [await readBoard(withCookie(cookie)), await save(cookie), await ask(cookie)]) {
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: "Sign in to continue." });
      }
    }
    expect((await readBoard()).status).toBe(401);
    const person = await register();
    expect((await readBoard(withCookie(person.cookie))).status).toBe(200);
    expect((await save(person.cookie)).status).toBe(200);
  });

  it("limits repeated sign-in, register and reset attempts per address", async () => {
    const person = await register();
    const ip = nextAddress();
    for (let attempt = 0; attempt < 10; attempt++) expect((await signIn(person.username, "wrong password", {}, ip)).status).toBe(401);
    const blocked = await signIn(person.username, person.password, {}, ip);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("x-retry-after"))).toBeGreaterThan(14 * 60);
    expect((await signIn(person.username, person.password)).status).toBe(200);

    const registerIp = nextAddress();
    for (let attempt = 0; attempt < 10; attempt++) await auth("/sign-up/email", { name: "x", username: person.username, email: person.email, password: "long enough" }, { ip: registerIp });
    expect((await auth("/sign-up/email", { name: "x", username: "fresh_one", email: "fresh@example.com", password: "long enough" }, { ip: registerIp })).status).toBe(429);

    vi.spyOn(console, "info").mockImplementation(() => {});
    const resetIp = nextAddress();
    for (let attempt = 0; attempt < 3; attempt++) expect((await auth("/request-password-reset", { email: person.email }, { ip: resetIp })).status).toBe(200);
    expect((await auth("/request-password-reset", { email: person.email }, { ip: resetIp })).status).toBe(429);
  });
});

describe("password reset", () => {
  it("resets once with the emailed token and signs out every other session", async () => {
    const person = await register();
    const token = await resetToken(person.email);
    expect((await auth("/reset-password", { token, newPassword: "a new password" })).status).toBe(200);
    await expect(requireUser(withCookie(person.cookie))).rejects.toMatchObject({ status: 401 });
    expect((await signIn(person.username, person.password)).status).toBe(401);
    expect((await signIn(person.username, "a new password")).status).toBe(200);
    expect((await auth("/reset-password", { token, newPassword: "another password" })).status).toBe(400);
  });

  it("rejects a token after one hour", async () => {
    const person = await register();
    const token = await resetToken(person.email);
    const { expiresAt } = db.prepare(`SELECT "expiresAt" FROM verification WHERE identifier = ?`).get(`reset-password:${token}`) as { expiresAt: string };
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(59 * 60 * 1000);
    expect(Date.parse(expiresAt) - Date.now()).toBeLessThanOrEqual(60 * 60 * 1000);
    db.prepare(`UPDATE verification SET "expiresAt" = ? WHERE identifier = ?`).run(new Date(Date.now() - 1000).toISOString(), `reset-password:${token}`);
    expect((await auth("/reset-password", { token, newPassword: "a new password" })).status).toBe(400);
  });

  it("names the account a live reset link is for, and nothing once it is used, unknown or missing (issue #93)", async () => {
    const person = await register();
    const token = await resetToken(person.email);
    const lookup = async (query: string) => {
      const response = await readResetLink(new Request(`http://localhost/api/account/reset${query}`));
      return [response.status, await response.json()];
    };
    expect(await lookup(`?token=${token}`)).toEqual([200, { username: person.username }]);
    expect((await auth("/reset-password", { token, newPassword: "a new password" })).status).toBe(200);
    for (const query of [`?token=${token}`, "?token=unknown", ""]) {
      expect(await lookup(query)).toEqual([404, { error: "This link has expired or was already used." }]);
    }
  });

  it("tells the page who is signed in, and 401 when nobody is (issue #93)", async () => {
    const person = await register();
    const response = await readAccount(withCookie(person.cookie, "http://localhost/api/account"));
    expect(await response.json()).toEqual({ id: expect.any(String), username: person.username, email: person.email, guest: false });
    expect((await readAccount(withCookie("", "http://localhost/api/account"))).status).toBe(401);
  });

  it("answers the same for an unknown email and sends nothing", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await auth("/request-password-reset", { email: "nobody@example.com" });
    expect(response.status).toBe(200);
    expect(log).not.toHaveBeenCalled();
  });

  it("emails the link through SMTP when configured, and never logs transport details", async () => {
    const person = await register();
    vi.stubEnv("SMTP_URL", "smtp://user:secret@mail.example.com:587");
    vi.stubEnv("EMAIL_FROM", "Forma <no-reply@example.com>");
    const sendMail = vi.fn().mockResolvedValue({});
    vi.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);
    await auth("/request-password-reset", { email: person.email });
    await vi.waitFor(() => expect(sendMail).toHaveBeenCalled());
    expect(nodemailer.createTransport).toHaveBeenCalledWith("smtp://user:secret@mail.example.com:587");
    expect(sendMail.mock.calls[0][0]).toMatchObject({ from: "Forma <no-reply@example.com>", to: person.email });
    expect(sendMail.mock.calls[0][0].text).toMatch(/\/api\/auth\/reset-password\/\S+/);

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    sendMail.mockRejectedValue(new Error("535 auth failed for user:secret"));
    await auth("/request-password-reset", { email: person.email });
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith("Password reset email could not be sent."));
    expect(JSON.stringify(error.mock.calls)).not.toContain("secret");
  });

  it("does not log the link in production without SMTP", async () => {
    const person = await register();
    vi.stubEnv("NODE_ENV", "production");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await auth("/request-password-reset", { email: person.email });
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith("Password reset email not sent: SMTP_URL is not set."));
    expect(info).not.toHaveBeenCalled();
  });
});

describe("guest demo (issue #94)", () => {
  const save = (cookie: string, actions: unknown[], revision = 0) => saveActions(new Request("http://localhost/api/board/actions",
    { method: "POST", headers: { cookie, origin: "http://localhost" }, body: JSON.stringify({ revision, actions }) }));
  const me = async (cookie: string) => (await readAccount(withCookie(cookie, "http://localhost/api/account"))).json();
  const boardsOf = (cookie: string) => readBoard(withCookie(cookie)).then(response => response.json());
  async function guest(ip = nextAddress()) {
    const response = await auth("/sign-in/anonymous", {}, { ip });
    expect(response.status).toBe(200);
    return cookieOf(response);
  }

  it("starts a guest with an empty workspace, and keeps guests away from the assistant on the server", async () => {
    const cookie = await guest();
    expect(await me(cookie)).toMatchObject({ username: null, guest: true });
    expect(await boardsOf(cookie)).toEqual({ revision: 0, columns: [], boards: [] });
    expect((await save(cookie, [{ type: "add-board", boardId: "guest-board", title: "Trip" }])).status).toBe(200);
    const ask = await askAssistant(new Request("http://localhost/api/assistant", { method: "POST", headers: { cookie, origin: "http://localhost" },
      body: JSON.stringify({ revision: 1, messages: [{ role: "user", content: "Add a card" }] }) }));
    expect([ask.status, await ask.json()]).toEqual([403, { error: "Create an account to use the assistant." }]);
    // A guest cannot start a second demo on top of the first.
    expect((await auth("/sign-in/anonymous", {}, { cookie })).status).toBe(400);
  });

  it("keeps the guest's boards on registering or signing in, and deletes the guest", async () => {
    const first = await guest();
    expect((await save(first, [{ type: "add-board", boardId: "kept-1", title: "Kept" }])).status).toBe(200);
    const guestId = (await me(first)).id;
    const name = `keeper${++accounts}`;
    const registered = await auth("/sign-up/email", { name, username: name, email: `${name}@example.com`, password: "correct horse" }, { cookie: first });
    expect(registered.status).toBe(200);
    const account = cookieOf(registered);
    expect(await me(account)).toMatchObject({ username: name, guest: false });
    expect(await boardsOf(account)).toMatchObject({ revision: 1, boards: [{ id: "kept-1", title: "Kept" }] });
    expect(db.prepare(`SELECT count(*) AS count FROM "user" WHERE id = ?`).get(guestId)).toEqual({ count: 0 });

    const second = await guest();
    expect((await save(second, [{ type: "add-board", boardId: "kept-2", title: "Also kept" }])).status).toBe(200);
    expect((await auth("/sign-in/username", { username: name, password: "correct horse" }, { cookie: second })).status).toBe(200);
    expect((await boardsOf(account)).boards).toEqual([{ id: "kept-1", title: "Kept" }, { id: "kept-2", title: "Also kept" }]);
  });

  it("signs in from a browser still holding a dead session's cookie", async () => {
    const person = await register();
    db.prepare(`DELETE FROM session WHERE "userId" = (SELECT id FROM "user" WHERE username = ?)`).run(person.username);
    const response = await auth("/sign-in/username", { username: person.username, password: person.password }, { cookie: person.cookie });
    expect(response.status).toBe(200);
    expect((await requireUser(withCookie(cookieOf(response)))).username).toBe(person.username);
    // Reads go to Better Auth unchanged.
    const session = await authGet(withCookie(cookieOf(response), "http://localhost/api/auth/get-session"));
    expect((await session.json()).user.username).toBe(person.username);
  });

  it("limits new guests per address and in all", async () => {
    const ip = nextAddress();
    for (let count = 0; count < 5; count++) await guest(ip);
    expect((await auth("/sign-in/anonymous", {}, { ip })).status).toBe(429);
    const now = new Date().toISOString();
    const { count } = db.prepare(`SELECT count(*) AS count FROM "user" WHERE "isAnonymous" = 1`).get() as { count: number };
    const insert = db.prepare(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt", "isAnonymous") VALUES (?, 'Anonymous', ?, 0, ?, ?, 1)`);
    db.transaction(() => { for (let index = count; index < guestLimit; index++) insert.run(`filler-${index}`, `filler-${index}@example.com`, now, now); })();
    try {
      const full = await auth("/sign-in/anonymous", {});
      expect([full.status, (await full.json()).message]).toEqual([503, "The demo is full right now. Create an account instead."]);
    } finally { db.prepare(`DELETE FROM "user" WHERE id LIKE 'filler-%'`).run(); }
  });

  it("deletes only guests without a live session, with their boards, after 30 days without a visit", async () => {
    const stale = await guest();
    const live = await guest();
    const staleId = (await me(stale)).id;
    expect((await save(stale, [{ type: "add-board", boardId: "stale-board", title: "Old" }])).status).toBe(200);
    const person = await register();
    // Sessions expire 30 days after the last visit; this one was last renewed 31 days ago.
    const { expiresAt } = db.prepare(`SELECT "expiresAt" FROM session WHERE "userId" = ?`).get(staleId) as { expiresAt: string };
    expect(expiresAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
    db.prepare(`UPDATE session SET "expiresAt" = ? WHERE "userId" = ?`).run(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(), staleId);
    db.prepare(`DELETE FROM session WHERE "userId" = (SELECT id FROM "user" WHERE username = ?)`).run(person.username);
    expect(deleteExpiredGuests(db)).toBeGreaterThanOrEqual(1);
    expect(db.prepare(`SELECT count(*) AS count FROM "user" WHERE id = ?`).get(staleId)).toEqual({ count: 0 });
    expect(db.prepare(`SELECT count(*) AS count FROM boards WHERE id = 'stale-board'`).get()).toEqual({ count: 0 });
    expect(await me(live)).toMatchObject({ guest: true });
    expect(db.prepare(`SELECT count(*) AS count FROM "user" WHERE username = ?`).get(person.username)).toEqual({ count: 1 });
  });

  it("renews the session cookie on a visit a day after the last renewal", async () => {
    const cookie = await guest();
    const id = (await me(cookie)).id;
    const response = await readAccount(withCookie(cookie, "http://localhost/api/account"));
    expect(response.headers.getSetCookie()).toEqual([]);
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    db.prepare(`UPDATE session SET "updatedAt" = ?, "expiresAt" = ? WHERE "userId" = ?`).run(old.toISOString(), new Date(old.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(), id);
    const renewed = await readAccount(withCookie(cookie, "http://localhost/api/account"));
    expect(renewed.headers.getSetCookie().join(";")).toMatch(/session_token=.*Max-Age=2592000/);
    const { expiresAt } = db.prepare(`SELECT "expiresAt" FROM session WHERE "userId" = ?`).get(id) as { expiresAt: string };
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(29 * 24 * 60 * 60 * 1000);
  });
});

describe("roles", () => {
  it("lets only administrators through admin checks", async () => {
    const person = await register();
    await expect(requireAdmin(withCookie(""))).rejects.toMatchObject({ status: 401 });
    expect((await requireUser(withCookie(person.cookie))).role).toBe("user");
    await expect(requireAdmin(withCookie(person.cookie))).rejects.toMatchObject({ status: 403 });
    // What npm run db:admin -- <username> does.
    db.prepare(`UPDATE "user" SET role = 'admin' WHERE username = ?`).run(person.username);
    expect((await requireAdmin(withCookie(person.cookie))).username).toBe(person.username);
  });
});

describe("development auto sign-in", () => {
  it("is off unless DEV_AUTO_SIGN_IN=1, and refused in production", () => {
    expect(devAutoSignIn({})).toBe(false);
    expect(devAutoSignIn({ DEV_AUTO_SIGN_IN: "1", NODE_ENV: "development" })).toBe(true);
    expect(() => devAutoSignIn({ DEV_AUTO_SIGN_IN: "1", NODE_ENV: "production" })).toThrow("must not be set in production");
  });

  it("makes requests without a session the seeded dev user, created once", async () => {
    await expect(requireUser(withCookie(""))).rejects.toMatchObject({ status: 401 });
    vi.stubEnv("DEV_AUTO_SIGN_IN", "1");
    const [first, second] = await Promise.all([requireUser(withCookie("")), requireUser(withCookie(""))]);
    expect(first.username).toBe(devUser.username);
    expect(second.id).toBe(first.id);
    expect(db.prepare(`SELECT count(*) AS count FROM "user" WHERE username = ?`).get(devUser.username)).toEqual({ count: 1 });
    // The dev user alone starts with the dummy board, under new ids (issue #92); other accounts start empty.
    const boards = boardRepository(db, first.id).read();
    expect(boards.boards.map(board => board.title)).toEqual(["Project board"]);
    expect(boards.columns.map(({ name, cards }) => [name, cards.map(card => card.title)])).toEqual(initialBoard.map(({ name, cards }) => [name, cards.map(card => card.title)]));
    expect(boards.columns.map(column => column.id)).not.toContain(initialBoard[0].id);
    expect((await signIn(devUser.username, devUser.password)).status).toBe(200);
    const person = await register();
    const registered = await requireUser(withCookie(person.cookie));
    expect(registered.username).toBe(person.username);
    expect(boardRepository(db, registered.id).read()).toEqual({ revision: 0, columns: [], boards: [] });
  });
});
