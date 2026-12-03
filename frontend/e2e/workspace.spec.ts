import { expect, type Page } from "@playwright/test";
import { test } from "./workspace-fixture";

// The workspace menu (issue #13): every top-level board, created, renamed, opened and deleted in place.
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });
const menu = (page: Page) => page.getByRole("dialog", { name: "Boards" });
async function openMenu(page: Page) {
  await page.getByRole("button", { name: "Boards", exact: true }).click();
  await expect(menu(page)).toBeVisible();
  return menu(page);
}

test("creates, renames and switches between top-level boards from the Boards menu", async ({ page }, info) => {
  await page.goto("/");
  let boards = await openMenu(page);
  await expect(boards.getByRole("link", { name: "Project board" })).toHaveAttribute("aria-current", "true");
  await page.screenshot({ path: info.outputPath("boards-menu.png") });
  await boards.getByRole("button", { name: "New board" }).click();
  await page.getByLabel(/Board name/).fill("Home");
  await page.getByRole("button", { name: "Create board", exact: true }).click();

  await expect(heading(page, "Home")).toBeFocused();
  await expect(page).toHaveURL(/\?board=/);
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
  const homeUrl = page.url();

  await heading(page, "Home").click();
  await page.getByLabel("Board title", { exact: true }).fill("Household");
  await page.getByLabel("Board title", { exact: true }).press("Enter");
  await expect(heading(page, "Household")).toBeVisible();
  await expect(page).toHaveTitle("Forma | Household");

  boards = await openMenu(page);
  await expect(boards.getByRole("listitem")).toHaveText(["Project board", "Household"]);
  await boards.getByRole("link", { name: "Project board" }).click();
  await expect(menu(page)).toBeHidden();
  await expect(heading(page, "Project board")).toBeFocused();
  await expect(page.getByRole("article")).toHaveCount(12);
  await page.goBack();
  await expect(heading(page, "Household")).toBeVisible();
  await page.goto(homeUrl);
  await expect(heading(page, "Household")).toBeVisible();
});

test("deletes boards after confirmation, down to an empty workspace that starts again", async ({ page, workspace }) => {
  workspace.boards.set("home", { cardId: null, title: "Home", columns: [] });
  await page.goto("/?board=home");
  await expect(heading(page, "Home")).toBeVisible();

  // Another board: the board in view stays.
  let boards = await openMenu(page);
  await boards.getByRole("button", { name: "Delete board Project board" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete this board?" });
  await expect(dialog).toContainText("Delete Project board and all its lists and cards?");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("button", { name: "Boards", exact: true })).toBeFocused();
  boards = await openMenu(page);
  await boards.getByRole("button", { name: "Delete board Project board" }).click();
  await dialog.getByRole("button", { name: "Delete board" }).click();
  await expect(heading(page, "Home")).toBeVisible();
  await expect(page.getByRole("button", { name: "Boards", exact: true })).toBeFocused();
  boards = await openMenu(page);
  await expect(boards.getByRole("listitem")).toHaveText(["Home"]);

  // The board in view, and the last one: an empty workspace at `/`, which a reload keeps.
  await boards.getByRole("button", { name: "Delete board Home" }).click();
  await dialog.getByRole("button", { name: "Delete board" }).click();
  await expect(page.getByRole("heading", { name: "No boards yet" })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await expect(page).toHaveTitle("Forma");
  await page.reload();
  await expect(page.getByRole("heading", { name: "No boards yet" })).toBeVisible();
  await expect((await openMenu(page)).getByText("No boards yet.")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "New board" }).click();
  await page.getByLabel(/Board name/).fill("Fresh start");
  await page.getByRole("button", { name: "Create board", exact: true }).click();
  await expect(heading(page, "Fresh start")).toBeFocused();
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
});
