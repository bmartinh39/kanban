import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../app/server/db/connection";
import { boardRepository } from "../app/server/db/repository";
import { googleCredentials, usernameFor } from "../app/server/auth";
import { GET as authGet, POST as authPost } from "../app/api/auth/[...all]/route";
import { GET as readAccount } from "../app/api/account/route";
import { GET as readProviders } from "../app/api/account/providers/route";
import { GET as readBoard } from "../app/api/board/route";
import { POST as saveActions } from "../app/api/board/actions/route";

vi.mock("server-only", () => ({}));
const db = openDatabase(":memory:", true);
vi.mock("../app/server/db", () => ({ getDatabase: () => db, getBoardRepository: (user: { id: string }) => boardRepository(db, user.id) }));

// getAuth() reads the credentials once, on first use, like a server process.
beforeAll(() => {
  vi.stubEnv("GOOGLE_CLIENT_ID", "test-client.apps.googleusercontent.com");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-secret");
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => { vi.unstubAllEnvs(); db.close(); });

let address = 0;
function auth(path: string, body: unknown, cookie = "") {
  return authPost(new Request(`http://localhost/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost", "x-forwarded-for": `198.51.100.${++address}`, cookie },
    body: JSON.stringify(body),
  }));
}
const cookieOf = (response: Response) => response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
const withCookie = (cookie: string, url: string) => new Request(url, { headers: { cookie } });
const me = async (cookie: string) => (await readAccount(withCookie(cookie, "http://localhost/api/account"))).json();
const boardsOf = (cookie: string) => readBoard(withCookie(cookie, "http://localhost/api/board")).then(response => response.json());
const save = (cookie: string, actions: unknown[]) => saveActions(new Request("http://localhost/api/board/actions",
  { method: "POST", headers: { cookie, origin: "http://localhost" }, body: JSON.stringify({ revision: 0, actions }) }));

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
type Claims = { sub: string; email: string; email_verified: boolean; name?: string };

/**
 * Signs in with Google through the real Better Auth routes. Google's side is controlled: the token endpoint answers
 * with an ID token for the given claims, so no request leaves the test.
 */
async function google(claims: Claims, cookie = "") {
  const start = await auth("/sign-in/social", { provider: "google", callbackURL: "/?board=b1", errorCallbackURL: "/?board=b1" }, cookie);
  expect(start.status).toBe(200);
  const state = new URL((await start.json()).url).searchParams.get("state")!;
  const idToken = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iss: "https://accounts.google.com", aud: "test-client.apps.googleusercontent.com", exp: Math.floor(Date.now() / 1000) + 3600, name: "Google Person", ...claims,
  })}.signature`;
  const token = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ access_token: "access", id_token: idToken, expires_in: 3600, token_type: "Bearer" }));
  const callback = await authGet(new Request(`http://localhost/api/auth/callback/google?code=granted&state=${state}`,
    { headers: { cookie: [cookie, cookieOf(start)].filter(Boolean).join("; ") } }));
  expect(String(token.mock.calls[0][0])).toBe("https://oauth2.googleapis.com/token");
  token.mockRestore();
  expect(callback.status).toBe(302);
  const location = new URL(callback.headers.get("location")!, "http://localhost");
  return { location: location.pathname + location.search, cookie: cookieOf(callback) };
}
const googleAccounts = (userId: string) => db.prepare(`SELECT count(*) AS count FROM account WHERE "userId" = ? AND "providerId" = 'google'`).get(userId) as { count: number };
const userCount = () => (db.prepare(`SELECT count(*) AS count FROM "user"`).get() as { count: number }).count;

describe("Google sign-in (issue #95)", () => {
  it("is offered only when both credentials are set", async () => {
    expect(await (await readProviders()).json()).toEqual({ google: true });
    expect(googleCredentials({ GOOGLE_CLIENT_ID: "id" })).toBeNull();
    expect(googleCredentials({})).toBeNull();
  });

  it("creates an account with a username from the email, and signs the same Google account in again", async () => {
    const first = await google({ sub: "g-new", email: "New.Person+x@gmail.com", email_verified: true });
    expect(first.location).toBe("/?board=b1");
    const account = await me(first.cookie);
    expect(account).toMatchObject({ username: "new.personx", email: "new.person+x@gmail.com", guest: false });
    expect(await boardsOf(first.cookie)).toEqual({ revision: 0, columns: [], boards: [] });
    const again = await google({ sub: "g-new", email: "new.person+x@gmail.com", email_verified: true });
    expect((await me(again.cookie)).id).toBe(account.id);
    expect(googleAccounts(account.id).count).toBe(1);
  });

  it("links to an existing account only when Google has verified the same email", async () => {
    const password = { name: "linked", username: "linked", email: "linked@example.com", password: "correct horse" };
    const registered = await auth("/sign-up/email", password);
    const id = (await me(cookieOf(registered))).id;
    expect((await save(cookieOf(registered), [{ type: "add-board", boardId: "linked-board", title: "Mine" }])).status).toBe(200);

    const users = userCount();
    const unverified = await google({ sub: "g-linked", email: "linked@example.com", email_verified: false });
    expect(new URL(unverified.location, "http://localhost").searchParams.get("error")).toBe("account_not_linked");
    expect(unverified.cookie).not.toContain("session_token");
    expect([googleAccounts(id).count, userCount()]).toEqual([0, users]);

    const verified = await google({ sub: "g-linked", email: "LINKED@example.com", email_verified: true });
    expect(await me(verified.cookie)).toMatchObject({ id, username: "linked" });
    expect(await boardsOf(verified.cookie)).toMatchObject({ boards: [{ id: "linked-board" }] });
    expect([googleAccounts(id).count, userCount()]).toEqual([1, users]);
    // The email was never confirmed, so Google takes the account over: the password and other sessions go.
    expect((await auth("/sign-in/username", { username: "linked", password: "correct horse" })).status).toBe(401);
    expect((await readAccount(withCookie(cookieOf(registered), "http://localhost/api/account"))).status).toBe(401);
    expect(await me(verified.cookie)).toMatchObject({ id });
  });

  it("keeps the password and sessions of an account whose email was confirmed", async () => {
    const registered = await auth("/sign-up/email", { name: "confirmed", username: "confirmed", email: "confirmed@example.com", password: "correct horse" });
    const { id } = await me(cookieOf(registered));
    db.prepare(`UPDATE "user" SET "emailVerified" = 1 WHERE id = ?`).run(id);
    const verified = await google({ sub: "g-confirmed", email: "confirmed@example.com", email_verified: true });
    expect(await me(verified.cookie)).toMatchObject({ id });
    expect((await auth("/sign-in/username", { username: "confirmed", password: "correct horse" })).status).toBe(200);
    expect((await readAccount(withCookie(cookieOf(registered), "http://localhost/api/account"))).status).toBe(200);
  });

  it("rejects an unverified email without creating an account", async () => {
    const users = userCount();
    const { location, cookie } = await google({ sub: "g-unverified", email: "unverified@example.com", email_verified: false });
    expect(location).toBe("/?board=b1&error=email_not_verified&error_description=Google+has+not+verified+this+email.");
    expect(cookie).not.toContain("session_token");
    expect(userCount()).toBe(users);
  });

  it("keeps a guest's boards and deletes the guest", async () => {
    const guest = cookieOf(await auth("/sign-in/anonymous", {}));
    const guestId = (await me(guest)).id;
    expect((await save(guest, [{ type: "add-board", boardId: "guest-google", title: "Trip" }])).status).toBe(200);
    const signedIn = await google({ sub: "g-guest", email: "guest.keeper@gmail.com", email_verified: true }, guest);
    expect(await me(signedIn.cookie)).toMatchObject({ username: "guest.keeper", guest: false });
    expect(await boardsOf(signedIn.cookie)).toMatchObject({ boards: [{ id: "guest-google", title: "Trip" }] });
    expect(db.prepare(`SELECT 1 FROM "user" WHERE id = ?`).get(guestId)).toBeUndefined();
  });

  it("picks a free, valid username", () => {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt", username) VALUES ('taken', 'x', 'taken@example.com', 1, ?, ?, 'sam')`).run(now, now);
    expect(usernameFor(db, "Sam@example.com")).toBe("sam2");
    expect(usernameFor(db, "a@example.com")).toBe("usera");
    expect(usernameFor(db, `${"long".repeat(10)}@example.com`)).toHaveLength(26);
  });
});
