import { expect, test as base, type Page } from "@playwright/test";
import { initialBoard, type Column } from "../app/board-state";
import { applyWorkspaceCommands, type BoardSnapshot, type Workspace } from "../app/board-commands";
import type { AssistantWorkspace } from "../app/assistant-commands";
import { assistantPanel, revealAssistant } from "./assistant-controls";

// A controlled workspace (issue #77) that applies saves with the server's own rules; no shared database.
type ControlledWorkspace = { boards: Workspace; revision: number; outline?: (current: string) => AssistantWorkspace };
const test = base.extend<{ workspace: ControlledWorkspace }>({
  workspace: async ({}, provide) => { await provide({ boards: new Map([["main", { cardId: null, columns: structuredClone(initialBoard) }]]), revision: 0 }); },
  page: async ({ page, workspace }, provide) => {
    const snapshot = (id: string): BoardSnapshot => {
      const path: NonNullable<BoardSnapshot["path"]> = [];
      for (let at: string | undefined = id; at;) {
        const cardId: string | null = workspace.boards.get(at)!.cardId;
        const parent: [string, { columns: Column[] }] | undefined = cardId ? [...workspace.boards].find(([, board]) => board.columns.some(column => column.cards.some(card => card.id === cardId))) : undefined;
        const title = parent ? parent[1].columns.flatMap(column => column.cards).find(card => card.id === cardId)!.title : "Project board";
        path.unshift(cardId ? { boardId: at, title, cardId } : { boardId: at, title });
        at = parent?.[0];
      }
      // Cards carry the board they own, as the server reports them.
      const owned = new Map([...workspace.boards].filter(([, board]) => board.cardId).map(([boardId, board]) => [board.cardId!, boardId]));
      const columns = workspace.boards.get(id)!.columns.map(column => ({ ...column, cards: column.cards.map(card =>
        owned.has(card.id) ? { ...card, boardId: owned.get(card.id) } : card) }));
      return path.length > 1 ? { columns, revision: workspace.revision, path } : { columns, revision: workspace.revision };
    };
    // What the server sends the assistant with each plan (issue #78): every board's lists and card titles.
    workspace.outline = current => ({ current, boards: [...workspace.boards].map(([id, board]) => {
      const { columns, path } = snapshot(id);
      return { id, path: path?.map(item => item.title) ?? ["Project board"], ...(board.cardId && { cardId: board.cardId }),
        columns: columns.map(({ id, name, lane, cards }) => ({ id, name, lane, cards: cards.map(({ id, title, boardId }) => boardId ? { id, title, boardId } : { id, title }) })) };
    }) });
    await page.route(/\/api\/board(\/actions)?(\?.*)?$/, async route => {
      const url = new URL(route.request().url());
      const id = url.searchParams.get("board") ?? "main";
      if (!workspace.boards.has(id)) return route.fulfill({ status: 404, json: { error: "This board no longer exists." } });
      if (url.pathname === "/api/board/actions") {
        const body = route.request().postDataJSON();
        if (body.revision !== workspace.revision) return route.fulfill({ status: 409, json: { error: "The board changed. Reload and retry." } });
        workspace.boards = applyWorkspaceCommands(workspace.boards, id, body.actions);
        workspace.revision++;
      }
      await route.fulfill({ json: snapshot(id) });
    });
    await provide(page);
  },
});

const card = (page: Page, title: string) => page.getByRole("article", { name: title, exact: true });
const breadcrumb = (page: Page) => page.getByRole("navigation", { name: "Breadcrumb" });

test("creates a board from a card, fills it, and moves around by breadcrumb, Back, Forward and reload", async ({ page }, info) => {
  await page.goto("/");
  await card(page, "A small moment of delight").getByRole("button", { name: "Create a board for A small moment of delight" }).click();
  const title = page.getByRole("heading", { level: 1, name: "A small moment of delight" });
  await expect(title).toBeFocused();
  await expect(page).toHaveURL(/\?board=/);
  const boardUrl = page.url();
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();

  await page.getByRole("button", { name: "Add list", exact: true }).click();
  await page.getByLabel(/List name/).fill("Guests");
  await page.getByRole("button", { name: "Create list", exact: true }).click();
  await page.getByRole("region", { name: "Guests column", exact: true }).getByRole("button", { name: "Add a card" }).click();
  await page.getByLabel(/Title/).fill("Send invitations");
  await page.getByRole("button", { name: "Add card", exact: true }).click();
  await expect(card(page, "Send invitations")).toBeVisible();

  // Phones show one link back to the parent instead of the full breadcrumb.
  const back = info.project.name === "mobile"
    ? breadcrumb(page).getByRole("link", { name: "Project board" }).last()
    : breadcrumb(page).getByRole("link", { name: "Project board" }).first();
  await expect(back).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1, name: "Project board" })).toBeFocused();
  const open = card(page, "A small moment of delight").getByRole("link", { name: "Open board A small moment of delight" });
  await expect(open).toBeVisible();

  await page.goBack();
  await expect(card(page, "Send invitations")).toBeVisible();
  await page.goForward();
  await expect(open).toBeVisible();
  await page.goto(boardUrl);
  await expect(card(page, "Send invitations")).toBeVisible();
  await expect(breadcrumb(page)).toContainText("A small moment of delight");
});

test("renames a board from its header and from its card", async ({ page }) => {
  await page.goto("/");
  await card(page, "Build a color story").getByRole("button", { name: "Create a board for Build a color story" }).click();
  await page.getByRole("heading", { level: 1, name: "Build a color story" }).click();
  await page.getByLabel("Board title", { exact: true }).fill("Palette");
  await page.getByLabel("Board title", { exact: true }).press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Palette" })).toBeFocused();
  await expect(page).toHaveTitle("Forma | Palette");

  await page.goBack();
  const owner = card(page, "Palette");
  await expect(owner).toBeVisible();
  await owner.getByRole("heading", { name: "Palette" }).click();
  await page.getByLabel("Title for Palette").fill("Colors");
  await page.getByLabel("Title for Palette").press("Enter");
  await card(page, "Colors").getByRole("link", { name: "Open board Colors" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Colors" })).toBeVisible();
});

test("deleting a card with a board says so, deletes the board, and its link then shows it is gone", async ({ page }) => {
  await page.goto("/");
  await card(page, "Find the right words").getByRole("button", { name: "Create a board for Find the right words" }).click();
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
  const boardUrl = page.url();
  await page.goBack();
  await card(page, "Find the right words").getByRole("button", { name: "Delete Find the right words" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete this card?" });
  await expect(dialog).toContainText("Its board is deleted too, with every list, card and board inside it.");
  await dialog.getByRole("button", { name: "Delete card and board", exact: true }).click();
  await expect(card(page, "Find the right words")).toHaveCount(0);

  await page.goto(boardUrl);
  await expect(page.getByRole("alert").filter({ hasText: "This board no longer exists." })).toBeVisible();
  await page.getByRole("link", { name: "Go to Project board" }).click();
  await expect(page.getByRole("article")).toHaveCount(11);
});

test("the board strip opens from the keyboard and never starts a card drag", async ({ page }, info) => {
  test.skip(info.project.name === "mobile", "Mouse and keyboard only");
  await page.goto("/");
  const strip = card(page, "Rethink the welcome email").getByRole("button", { name: "Create a board for Rethink the welcome email" });
  const box = (await strip.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 80, { steps: 5 });
  await expect(page.locator(".drag-preview")).toHaveCount(0);
  await page.mouse.up();

  await strip.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Rethink the welcome email" })).toBeFocused();
});

test("the assistant keeps its draft while moving between boards", async ({ page }, info) => {
  test.skip(info.project.name === "mobile", "The desktop panel stays open; the mobile drawer closes on navigation");
  await page.goto("/");
  const draft = page.getByLabel("What would you like to change?");
  await draft.fill("Plan the guest list");
  await card(page, "Map the first-time experience").getByRole("button", { name: "Create a board for Map the first-time experience" }).click();
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
  await expect(draft).toHaveValue("Plan the guest list");
  await breadcrumb(page).getByRole("link", { name: "Project board" }).first().click();
  await expect(draft).toHaveValue("Plan the guest list");
});

test("the assistant builds a board with a list and a card in one request, then deletes the list after naming its board (issue #78)", async ({ page, workspace }) => {
  const operation = (fields: Record<string, unknown>) => ({ type: "create", board: null, list: null, sourceBoard: null, sourceList: null, card: null, title: null, details: null, ...fields });
  const replies = [
    [operation({ type: "create-board", card: "Rethink the welcome email" }), operation({ type: "create-list", board: "Rethink the welcome email", title: "Drafts" }),
      operation({ board: "Rethink the welcome email", list: "Drafts", title: "Subject line" })],
    [operation({ type: "delete-list", board: "Rethink the welcome email", list: "Drafts" })],
  ];
  await page.route("**/api/assistant", route => route.fulfill({ json: {
    message: "Done", operations: replies.shift(), revision: route.request().postDataJSON().revision, workspace: workspace.outline!("main"),
  } }));
  await page.goto("/");
  await revealAssistant(page);
  const panel = assistantPanel(page);
  const ask = async (text: string) => {
    await panel.getByLabel("What would you like to change?").fill(text);
    await panel.getByRole("button", { name: "Send" }).click();
  };
  await ask("Give the welcome email a board with a Drafts list and a Subject line card");
  await expect(panel.getByRole("log")).toContainText('Created a board for "Rethink the welcome email".');
  await expect(panel.getByRole("log")).toContainText('Created list "Drafts" on "Rethink the welcome email".');
  await expect(panel.getByRole("log")).toContainText('Created "Subject line" in Drafts on "Rethink the welcome email".');

  await ask("Delete Drafts there");
  const dialog = page.getByRole("dialog", { name: "Delete this list?" });
  await expect(dialog).toContainText("Deleting Drafts on Project board > Rethink the welcome email also deletes its 1 card.");
  await dialog.getByRole("button", { name: "Delete list", exact: true }).click();
  await expect(panel.getByRole("log")).toContainText('Deleted list "Drafts" on "Rethink the welcome email" and its cards.');
  if (await page.getByRole("button", { name: "Close assistant" }).isVisible()) await page.getByRole("button", { name: "Close assistant" }).click();
  await card(page, "Rethink the welcome email").getByRole("link", { name: "Open board Rethink the welcome email" }).click();
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
});
