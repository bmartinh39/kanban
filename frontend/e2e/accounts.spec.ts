import { expect, test as base, type Browser, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { join } from "node:path";

// Real accounts against the test server (issue #93); nothing here is intercepted. Every test starts signed out and
// uses its own client address, because attempt limits count per address.
type Person = { username: string; email: string; password: string; boardId: string };
const test = base.extend<{ address: string; person: Person }>({
  address: async ({}, provide) => provide(`10.${random(250)}.${random(250)}.${random(250)}`),
  extraHTTPHeaders: async ({ address }, provide) => provide({ "x-forwarded-for": address }),
  // A registered account with one board, "Launch plan", holding the list "Ideas".
  person: async ({ request }, provide) => {
    const username = `u${Date.now().toString(36)}${random(1e6).toString(36)}`;
    const person = { username, email: `${username}@example.com`, password: "first-password", boardId: `board-${username}` };
    expect((await request.post("/api/auth/sign-up/email", { data: { name: username, ...person } })).status()).toBe(200);
    expect((await request.post("/api/board/actions", { data: { revision: 0, actions: [
      { type: "add-board", boardId: person.boardId, title: "Launch plan" },
      { type: "create-list", listId: `list-${username}`, name: "Ideas", color: "#6fd6a8", lane: 0, boardId: person.boardId },
    ] } })).status()).toBe(200);
    await request.post("/api/auth/sign-out", { data: {} });
    await provide(person);
  },
});
test.use({ storageState: { cookies: [], origins: [] } });
const random = (below: number) => Math.floor(Math.random() * below);
const database = () => new Database(join(process.env.KANBAN_UI_DATABASE_DIRECTORY!, "board.sqlite"));
const signInDialog = (page: Page) => page.getByRole("dialog", { name: "Welcome back" });

async function signIn(page: Page, identifier: string, password: string) {
  const dialog = signInDialog(page);
  await dialog.getByLabel("Username or email").fill(identifier);
  await dialog.getByLabel("Password", { exact: true }).fill(password);
  await dialog.getByRole("button", { name: "Sign in", exact: true }).last().click();
}
async function signedInPage(browser: Browser, address: string, person: Person, url = "/") {
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": address } });
  const page = await context.newPage();
  await page.goto(url);
  await signIn(page, person.username, person.password);
  return page;
}

test("signed out, sign-in comes first, then the requested board opens", async ({ page, person }) => {
  await page.goto(`/?board=${person.boardId}`);
  const dialog = signInDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "Sign in" })).toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByLabel("Keep me signed in for 30 days")).toBeChecked();
  await expect(page.getByRole("heading", { name: "Ideas" })).toHaveCount(0);
  await signIn(page, person.email, person.password);
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Launch plan", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ideas", level: 2 })).toBeVisible();
  expect(new URL(page.url()).search).toBe(`?board=${person.boardId}`);
  // Signed in, a reload goes straight to the board.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Ideas", level: 2 })).toBeVisible();
  await expect(signInDialog(page)).toHaveCount(0);
});

test("a session kept only until the browser closes when Keep me signed in is off", async ({ page, person }) => {
  await page.goto("/");
  await signInDialog(page).getByLabel("Keep me signed in for 30 days").uncheck();
  await signIn(page, person.username, person.password);
  await expect(page.getByRole("heading", { name: "Launch plan", level: 1 })).toBeVisible();
  const session = (await page.context().cookies()).find(cookie => cookie.name.endsWith("session_token"))!;
  expect(session.expires).toBe(-1);
});

test("a wrong password says so without saying whether the account exists, and too many attempts lock sign-in", async ({ page, person }) => {
  await page.goto("/");
  const dialog = signInDialog(page);
  const wrong = "That username or password is not right. Check both and try again.";
  await signIn(page, person.username, "not-the-password");
  await expect(dialog.getByRole("alert")).toHaveText(wrong);
  await signIn(page, "nobody-has-this-name", "not-the-password");
  await expect(dialog.getByRole("alert")).toHaveText(wrong);
  for (let tries = 2; tries < 10; tries++) {
    expect((await page.request.post("/api/auth/sign-in/username", { data: { username: person.username, password: "wrong-password" } })).status()).toBe(401);
  }
  await signIn(page, person.username, person.password);
  await expect(dialog.getByRole("alert")).toHaveText(/^Too many attempts\. Try again in 1[45] minutes, or reset your password\.$/);
  await expect(dialog.getByRole("button", { name: "Sign in", exact: true }).last()).toBeDisabled();
  await dialog.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByRole("dialog", { name: "Forgot your password?" })).toBeVisible();
});

test("registers a new account, which starts with an empty workspace, and names a taken username or email", async ({ page, person }) => {
  await page.goto("/");
  await signInDialog(page).getByRole("tab", { name: "Create account" }).click();
  const dialog = page.getByRole("dialog", { name: "Create your account" });
  const username = dialog.getByLabel("Username");
  const email = dialog.getByLabel("Email");
  await username.fill(person.username);
  await email.fill(`other-${person.email}`);
  await dialog.getByLabel("Password").fill("long-enough");
  await dialog.getByRole("button", { name: "Create account" }).last().click();
  await expect(username).toHaveAttribute("aria-invalid", "true");
  await expect(username).toHaveAccessibleDescription("This username is taken. Try another.");
  await username.fill(`n${person.username}`);
  await email.fill(person.email);
  await dialog.getByRole("button", { name: "Create account" }).last().click();
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveAccessibleDescription(/^This email already has an account. Sign in or reset the password/);
  await email.fill(`n${person.email}`);
  await dialog.getByRole("button", { name: "Create account" }).last().click();
  await expect(page.getByRole("heading", { name: "No boards yet" })).toBeVisible();
  await page.getByRole("button", { name: `Account: n${person.username}` }).click();
  await expect(page.getByRole("dialog", { name: `n${person.username}` })).toContainText(`n${person.email}`);
});

test("the account menu shows the account and signs out back to sign-in on the same board", async ({ page, person }) => {
  await page.goto(`/?board=${person.boardId}`);
  await signIn(page, person.username, person.password);
  await page.getByRole("button", { name: `Account: ${person.username}` }).click();
  const menu = page.getByRole("dialog", { name: person.username });
  await expect(menu).toContainText(person.email);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(page.getByRole("button", { name: `Account: ${person.username}` })).toBeFocused();
  await page.getByRole("button", { name: `Account: ${person.username}` }).click();
  await menu.getByRole("button", { name: "Sign out" }).click();
  await expect(signInDialog(page)).toBeVisible();
  expect(new URL(page.url()).search).toBe(`?board=${person.boardId}`);
  expect((await page.request.get("/api/board")).status()).toBe(401);
  await signIn(page, person.username, person.password);
  await expect(page.getByRole("heading", { name: "Launch plan", level: 1 })).toBeVisible();
});

test("resets a forgotten password with a single-use link, which signs out other devices", async ({ page, browser, address, person }) => {
  const other = await signedInPage(browser, address, person, `/?board=${person.boardId}`);
  await expect(other.getByRole("heading", { name: "Ideas", level: 2 })).toBeVisible();
  await page.goto("/");
  await signInDialog(page).getByRole("button", { name: "Forgot password?" }).click();
  const forgot = page.getByRole("dialog", { name: "Forgot your password?" });
  await forgot.getByLabel("Email").fill(person.email);
  await forgot.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("dialog", { name: "Check your email" })).toContainText(`If an account uses ${person.email}, a link is on its way. It works once, for 1 hour.`);
  // The email's link; development servers only log it.
  const db = database();
  let token: string;
  try {
    token = (db.prepare(`SELECT identifier FROM verification JOIN "user" ON "user".id = verification.value WHERE "user".username = ?`).get(person.username) as { identifier: string }).identifier.slice("reset-password:".length);
  } finally { db.close(); }
  await page.goto(`/api/auth/reset-password/${token}?callbackURL=/`);
  const reset = page.getByRole("dialog", { name: "Set a new password" });
  await expect(reset).toContainText(`For ${person.username}`);
  await reset.getByLabel("New password").fill("second-password");
  await reset.getByRole("button", { name: "Set password and sign in" }).click();
  await expect(page.getByRole("heading", { name: "Launch plan", level: 1 })).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  // The other device was signed out; the link does not work twice.
  await other.reload();
  await expect(signInDialog(other)).toBeVisible();
  await other.goto(`/api/auth/reset-password/${token}?callbackURL=/`);
  await expect(other.getByRole("dialog", { name: "This link no longer works" })).toBeVisible();
  await other.getByRole("button", { name: "Back to sign in" }).click();
  await signIn(other, person.username, "second-password");
  await expect(other.getByRole("heading", { name: "Launch plan", level: 1 })).toBeVisible();
  await other.context().close();
});

test("an expired session asks to sign in again over the board, keeps its place and never replays the save", async ({ page, person }) => {
  await page.goto(`/?board=${person.boardId}`);
  await signIn(page, person.username, person.password);
  const list = page.getByRole("region", { name: "Ideas column" });
  await expect(list).toBeVisible();
  const db = database();
  try { db.prepare(`DELETE FROM session WHERE "userId" = (SELECT id FROM "user" WHERE username = ?)`).run(person.username); } finally { db.close(); }
  await list.getByRole("button", { name: "Add a card" }).click();
  await page.getByLabel(/Title/).fill("Written while signed out");
  await page.getByRole("button", { name: "Add card", exact: true }).click();
  const expired = page.getByRole("dialog", { name: "You have been signed out" });
  await expect(expired).toContainText("Everything saved before now is safe.");
  await expired.getByRole("button", { name: "Sign in again" }).click();
  await signIn(page, person.username, person.password);
  await expect(signInDialog(page)).toBeHidden();
  expect(new URL(page.url()).search).toBe(`?board=${person.boardId}`);
  await expect(page.locator(".save-status")).toHaveText("Saved");
  await expect(page.getByRole("heading", { name: "Written while signed out" })).toHaveCount(0);
  const saved = await (await page.request.get(`/api/board?board=${person.boardId}`)).json();
  expect(saved.columns[0].cards).toEqual([]);
});

test("the sign-in dialog is a bottom sheet on phones and a centered modal elsewhere", async ({ page }, info) => {
  await page.goto("/");
  const dialog = signInDialog(page);
  await expect(dialog).toBeVisible();
  // Measure once the slide-in has finished.
  await dialog.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
  const box = (await dialog.boundingBox())!;
  const viewport = page.viewportSize()!;
  if (info.project.name === "mobile") {
    expect(Math.round(box.y + box.height)).toBe(viewport.height);
    expect(Math.round(box.width)).toBe(viewport.width);
  } else expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThan(2);
});

// Google sign-in (issue #95): the page goes to Google and comes back to the same board; Google's side is stubbed.
test("Continue with Google goes to Google from either tab, and explains an unverified email on return", async ({ page, person }) => {
  await page.route("https://accounts.google.com/**", route => route.fulfill({ contentType: "text/html", body: "<title>Google</title>" }));
  await page.goto(`/?board=${person.boardId}`);
  const dialog = signInDialog(page);
  await dialog.getByRole("tab", { name: "Create account" }).click();
  await expect(page.getByRole("dialog", { name: "Create your account" }).getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await page.getByRole("tab", { name: "Sign in" }).click();
  await dialog.getByRole("button", { name: "Continue with Google" }).click();
  await page.waitForURL(/^https:\/\/accounts\.google\.com\//);
  const google = new URL(page.url());
  expect(google.searchParams.get("client_id")).toBe("test-client.apps.googleusercontent.com");
  expect(google.searchParams.get("redirect_uri")).toMatch(/\/api\/auth\/callback\/google$/);

  await page.goto(`/?board=${person.boardId}&error=email_not_verified`);
  await expect(signInDialog(page).getByRole("alert")).toHaveText("Google has not verified the email on that account, so it cannot sign in to Forma.");
  expect(new URL(page.url()).search).toBe(`?board=${person.boardId}`);
});

// Guests (issue #94): a demo without registering, whose boards come along when they register or sign in.
async function startDemo(page: Page) {
  await page.goto("/");
  await signInDialog(page).getByRole("button", { name: "Try the demo without an account" }).click();
  await expect(page.getByRole("heading", { name: "No boards yet" })).toBeVisible();
  await page.locator(".empty-board").getByRole("button", { name: "New board" }).click();
  await page.getByLabel(/Board name/).fill("Demo trip");
  await page.getByRole("button", { name: "Create board", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Demo trip", level: 1 })).toBeVisible();
}

test("a guest tries the demo without the assistant, then registers and keeps their boards", async ({ page, person }, info) => {
  await startDemo(page);
  await expect(page.getByRole("button", { name: "Account: Guest" })).toBeVisible();
  await expect(page.locator(".guest-banner")).toContainText("30 days without a visit");
  const mobile = info.project.name === "mobile";
  if (mobile) await page.getByRole("button", { name: "AI Assistant" }).click();
  const assistant = page.locator("#board-assistant");
  await expect(assistant).toContainText("Create an account to use the assistant");
  await expect(assistant.getByLabel("What would you like to change?")).toHaveCount(0);
  await assistant.getByRole("button", { name: "Create account" }).click();
  const dialog = page.getByRole("dialog", { name: "Create your account" });
  await expect(dialog).toContainText("Using the demo? Your boards come with you.");
  await expect(dialog.getByRole("button", { name: "Try the demo without an account" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  if (mobile) await page.getByRole("button", { name: "AI Assistant" }).click();
  await assistant.getByRole("button", { name: "Create account" }).click();
  const username = `g${person.username}`;
  await dialog.getByLabel("Username").fill(username);
  await dialog.getByLabel("Email").fill(`g${person.email}`);
  await dialog.getByLabel("Password").fill("long-enough");
  await dialog.getByRole("button", { name: "Create account" }).last().click();
  await expect(page.getByRole("button", { name: `Account: ${username}` })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Demo trip", level: 1 })).toBeVisible();
  await expect(page.locator(".guest-banner")).toHaveCount(0);
  if (mobile) await page.getByRole("button", { name: "AI Assistant" }).click();
  await expect(assistant.getByLabel("What would you like to change?")).toBeVisible();
});

test("a guest signing in to an existing account brings their demo boards along", async ({ page, person }) => {
  await startDemo(page);
  await page.getByRole("button", { name: "Account: Guest" }).click();
  await page.getByRole("dialog", { name: "Guest" }).getByRole("button", { name: "Sign in" }).click();
  await expect(signInDialog(page)).toContainText("Your demo boards come with you.");
  await signIn(page, person.username, person.password);
  await expect(page.getByRole("button", { name: `Account: ${person.username}` })).toBeVisible();
  await page.getByRole("button", { name: "Boards" }).click();
  const boards = page.getByRole("dialog", { name: "Boards" });
  await expect(boards.getByRole("link")).toHaveText(["Launch plan", "Demo trip"]);
});

test("a guest past a limit sees why once: in the form that asked, or on the board with Create account (issue #96)", async ({ page }) => {
  await startDemo(page);
  const { path, revision } = await (await page.request.get("/api/board")).json();
  // Ids are unique across the database, which every browser project shares.
  const [list, card] = [crypto.randomUUID(), crypto.randomUUID()];
  // Five boards, the guest limit, and a card on the first to give a board.
  expect((await page.request.post("/api/board/actions", { data: { revision, actions: [
    ...[2, 3, 4, 5].map(index => ({ type: "add-board", boardId: crypto.randomUUID(), title: `Board ${index}` })),
    { type: "create-list", listId: list, name: "Ideas", color: "#6fd6a8", lane: 0, boardId: path[0].boardId },
    { type: "add", columnId: list, card: { id: card, title: "Packing", details: "" } },
  ] } })).status()).toBe(200);
  await page.reload();
  const limit = "You can have up to 5 boards, nested boards included. Create an account for more.";
  await page.getByRole("button", { name: "Boards", exact: true }).click();
  await page.getByRole("dialog", { name: "Boards" }).getByRole("button", { name: "New board" }).click();
  await page.getByLabel(/Board name/).fill("One too many");
  await page.getByRole("button", { name: "Create board", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText(limit);
  await expect(page.getByText(limit)).toHaveCount(1);
  await expect(page.locator(".save-status")).toHaveText("Saved");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Without a form, the board says why, with no reload to offer, and invites the guest to register.
  await page.getByRole("button", { name: "Create a board for Packing" }).click();
  const notice = page.locator(".storage-error");
  await expect(notice.getByRole("alert")).toHaveText(limit);
  await expect(notice.getByRole("button", { name: "Reload board" })).toHaveCount(0);
  await expect(page.locator(".save-status")).toHaveText("Saved");
  await notice.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("dialog", { name: "Create your account" })).toBeVisible();
});
