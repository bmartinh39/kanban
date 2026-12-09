import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Page } from "@playwright/test";
import { expect, test, visibleBoardFrame, expectKeyboardDropTarget, grabPoint } from "./fixtures";

const list = (page: Page, name: string) => page.getByRole("region", { name: `${name} column`, exact: true });
async function createList(page: Page, name: string) {
  const trigger = page.getByRole("button", { name: "Add list", exact: true });
  await trigger.click();
  await page.getByLabel(/List name/).fill(name);
  await page.getByRole("button", { name: "Create list", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".save-status")).toHaveText("Saved");
  await expect(trigger).toBeFocused();
  await expect(list(page, name.trim())).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Add list", exact: true })).toBeVisible();
});

test("deletes a populated list and its cards only after confirmation", async ({ page, boardState }) => {
  const before = structuredClone(boardState);
  const trigger = page.getByRole("button", { name: "Delete list Ideas", exact: true });
  for (const action of ["Cancel", "Escape", "Close dialog", "backdrop"]) {
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Delete this list?" });
    await expect(dialog).toContainText("also deletes its 3 cards");
    await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    if (action === "Escape") await page.keyboard.press("Escape");
    else if (action === "backdrop") await page.mouse.click(2, 2);
    else await dialog.getByRole("button", { name: action, exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(boardState).toEqual(before);
  }
  await trigger.click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete list", exact: true }).click();
  await expect(list(page, "Ideas")).toHaveCount(0);
  await expect(page.getByRole("article")).toHaveCount(9);
  expect(boardState.columns).toEqual(before.columns.slice(1));
  await expect(page.getByRole("button", { name: "Add list", exact: true })).toBeFocused();
  await page.reload();
  await expect(list(page, "Ideas")).toHaveCount(0);
  await expect(page.getByRole("region", { name: / column$/ })).toHaveCount(4);
});

test("deletes the last empty list and can create a fresh list", async ({ page, boardState }) => {
  boardState.columns = [{ id: "only", name: "Only", color: "#79bdf0", lane: 0, cards: [] }];
  await page.reload();
  await page.getByRole("button", { name: "Delete list Only", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Delete list", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("region", { name: / column$/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "This board is empty" })).toBeVisible();
  await expect(page.getByText("Add a list to start organizing Project board.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add list", exact: true })).toBeFocused();
  expect(boardState.columns).toEqual([]);
  await createList(page, "Fresh");
  await expect(page.getByRole("region", { name: / column$/ })).toHaveCount(1);
});

test("a stale list deletion reloads the latest board without removing cards", async ({ page, boardState }) => {
  const before = structuredClone(boardState);
  boardState.revision++;
  await page.getByRole("button", { name: "Delete list Ideas", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete list", exact: true }).click();
  await expect(page.locator(".storage-error").getByRole("alert")).toContainText("changed");
  expect(boardState.columns).toEqual(before.columns);
  await expect(page.getByRole("article")).toHaveCount(12);
});

test("keyboard creation rejects blank names and every cancellation leaves the board unchanged", async ({ page, boardState }) => {
  const before = structuredClone(boardState);
  const trigger = page.getByRole("button", { name: "Add list", exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const name = page.getByLabel(/List name/);
  await expect(name).toBeFocused();
  await expect(page.getByRole("button", { name: "Create list" })).toBeDisabled();
  await name.fill("   ");
  await name.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "Close dialog" }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Close dialog" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  for (const action of ["Cancel", "Close dialog", "backdrop"]) {
    await trigger.click();
    await name.fill("Discarded");
    if (action === "backdrop") await page.mouse.click(2, 2);
    else await page.getByRole("button", { name: action, exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
  expect(boardState).toEqual(before);
  await expect(page.getByRole("region", { name: / column$/ })).toHaveCount(5);
});

test("creates empty trimmed lists, renames, adds cards, and reaches every list", async ({ page, boardState }, info) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await expect(page).toHaveTitle(/Forma/);
  await createList(page, "  Released  ");
  await expect(list(page, "Released").getByRole("article")).toHaveCount(0);
  await expect(list(page, "Released")).toContainText("Drop a card here or add one below.");
  expect(boardState.columns[5].name).toBe("Released");
  await page.getByRole("heading", { name: "Released", level: 2, exact: true }).click();
  await page.getByLabel("Column name", { exact: true }).fill("Shipped");
  await page.getByLabel("Column name", { exact: true }).press("Enter");
  await expect(list(page, "Shipped")).toBeVisible();
  await list(page, "Shipped").getByRole("button", { name: "Add a card" }).click();
  await page.getByLabel(/Title/).fill("New task");
  await page.getByLabel(/Details/).fill("Useful context");
  await page.getByRole("button", { name: "Add card", exact: true }).click();
  await expect(list(page, "Shipped").getByRole("heading", { name: "New task" })).toBeVisible();
  await createList(page, "Later");
  await expect(page.getByRole("region", { name: / column$/ })).toHaveCount(7);
  await expect(page.getByRole("article")).toHaveCount(13);
  const first = (await list(page, "Ideas").boundingBox())!;
  const sixth = (await list(page, "Shipped").boundingBox())!;
  expect(sixth.y).toBeGreaterThan(first.y);
  expect(await page.getByLabel("Project board columns").evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const widths = await page.getByRole("region", { name: / column$/ }).evaluateAll(elements => elements.map(element => element.getBoundingClientRect().width));
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1);
  expect(Math.min(...widths)).toBeGreaterThanOrEqual(220);
  for (const column of boardState.columns) {
    const target = list(page, column.name).getByRole("heading", { name: column.name, level: 2, exact: true });
    await target.focus();
    await expect(target).toBeInViewport();
  }
  await page.getByRole("heading", { name: "Shipped", level: 2, exact: true }).focus();
  await page.getByRole("heading", { name: "Shipped", level: 2, exact: true }).evaluate(element => element.scrollIntoView({ block: "start" }));
  await page.evaluate(() => window.scrollBy(0, -80));
  const assistant = page.getByRole("region", { name: "Board assistant", exact: true });
  if (page.viewportSize()!.width <= 700) await expect(assistant).toBeHidden();
  else await expect(assistant).toBeInViewport();
  await page.screenshot({ path: join(tmpdir(), `kanban-issue3-${info.project.name}.png`) });
  await expect(page.locator("nextjs-portal").getByText(/error/i)).toHaveCount(0);
  expect(errors).toEqual([]);
  const saved = structuredClone(boardState);
  await page.reload();
  await expect(page.getByRole("region", { name: / column$/ })).toHaveCount(7);
  expect(boardState).toEqual(saved);
});

for (const input of ["pointer", "keyboard"] as const) {
  test(`${input} moves cards into and out of a new list without losing content or IDs`, async ({ page, boardState }) => {
    await createList(page, "Released");
    const original = structuredClone(boardState.columns[4].cards[0]);
    const handle = () => page.getByTestId(`card-${original.id}`);
    for (const targetName of ["Released", "Done"]) {
      await expect(page.locator(".drag-preview")).toHaveCount(0);
      const target = list(page, targetName);
      if (input === "keyboard") {
        await handle().focus();
        await page.keyboard.press("Space");
        await expect(handle()).toHaveClass(/is-dragging/);
        await expectKeyboardDropTarget(page);
        await page.keyboard.press(targetName === "Released" ? "ArrowRight" : "ArrowLeft");
      } else {
        await handle().evaluate(element => element.scrollIntoView({ block: "start" }));
        await page.evaluate(() => window.scrollBy(0, -80));
        const { x, y } = await grabPoint(handle());
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 9, y);
        await expect(handle()).toHaveClass(/is-dragging/);
        // Scroll while dragging so the destination fits inside the real board frame.
        await target.locator(".column-header").evaluate(element => element.scrollIntoView({ block: "center", inline: "center" }));
        const bounds = (await target.boundingBox())!;
        const frame = await visibleBoardFrame(page);
        const viewport = (await page.getByLabel("Project board columns").boundingBox())!;
        const left = Math.max(bounds.x, frame.x, viewport.x);
        const right = Math.min(bounds.x + bounds.width, frame.x + frame.width, viewport.x + viewport.width);
        await page.mouse.move((left + right) / 2, bounds.y + 75, { steps: 12 });
      }
      await expect(target).toHaveClass(/is-over/);
      if (input === "keyboard") await page.keyboard.press("Space");
      else await page.mouse.up();
      await expect(target.getByTestId(`card-${original.id}`)).toBeAttached();
      await expect(page.locator(".save-status")).toHaveText("Saved");
      await expect(page.locator(".drag-preview")).toHaveCount(0);
      expect(boardState.columns.find(column => column.name === targetName)!.cards.find(card => card.id === original.id)).toEqual(original);
      expect(boardState.columns.flatMap(column => column.cards)).toHaveLength(12);
    }
    expect(boardState.revision).toBe(3);
  });
}

for (const status of [409, 503]) {
  test(`list creation recovers from HTTP ${status} without replaying or showing an unsaved list`, async ({ page, boardState }) => {
    const before = structuredClone(boardState);
    let writes = 0;
    await page.route("**/api/board/actions", route => {
      writes++;
      return route.fulfill({ status, json: { error: status === 409 ? "The board changed. Reload and retry." : "Board storage is unavailable." } });
    });
    await page.getByRole("button", { name: "Add list", exact: true }).click();
    await page.getByLabel(/List name/).fill("Must not appear");
    await page.getByRole("button", { name: "Create list" }).click();
    // The dialog keeps the draft and says why; the board, read back, shows no second message.
    await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
    await expect(page.locator(".storage-error")).toHaveCount(0);
    await expect(page.getByRole("region", { name: / column$/ })).toHaveCount(5);
    expect(boardState).toEqual(before);
    expect(writes).toBe(1);
  });
}

test("stacks a wrapped list directly under the list above it instead of under the tallest one", async ({ page, boardState }) => {
  test.skip(page.viewportSize()!.width <= 700, "Narrow screens show a single lane");
  const cards = Array.from({ length: 6 }, (_, index) => ({ id: `tall-${index}`, title: `Tall card ${index}`, details: "Details" }));
  boardState.columns = Array.from({ length: 8 }, (_, index) => ({ id: `l${index}`, name: `List ${index}`, color: "#79bdf0", lane: index % 3, cards: index ? [] : cards }));
  await page.reload();
  // Lists keep their stored lanes (issue #53); List 4 shares List 1's lane.
  await expect.poll(() => page.locator(".board-lane").count()).toBeGreaterThanOrEqual(3);
  const tall = await list(page, "List 0").boundingBox();
  const short = await list(page, "List 1").boundingBox();
  const wrapped = await list(page, "List 4").boundingBox();
  expect(wrapped!.x).toBeCloseTo(short!.x, 0);
  expect(wrapped!.y - (short!.y + short!.height)).toBeLessThanOrEqual(20);
  expect(wrapped!.y).toBeLessThan(tall!.y + tall!.height);
});

test("creates a list with a color picked on the wheel and keeps it after reload (issue #51)", async ({ page, boardState }, info) => {
  await page.getByRole("button", { name: "Add list", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const wheel = dialog.getByRole("slider", { name: "Color wheel" });
  const custom = dialog.getByRole("button", { name: "Custom color" });
  await expect(dialog.getByRole("button", { name: "Green" })).toHaveAttribute("aria-pressed", "true");
  // The wheel is collapsed and out of the Tab order until the Custom color swatch opens it (issue #59).
  const collapsedHeight = (await dialog.boundingBox())!.height;
  await custom.focus();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await custom.click();
  await expect(custom).toHaveAttribute("aria-expanded", "true");
  await expect.poll(async () => (await dialog.boundingBox())!.height).toBeGreaterThan(collapsedHeight + 140);
  await page.screenshot({ path: info.outputPath("list-color-dialog.png") });
  // The right edge of the wheel is hue 90 at full saturation.
  const box = (await wheel.boundingBox())!;
  await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
  await expect(wheel).toHaveAttribute("aria-valuetext", /^Hue 9\d degrees, saturation 9\d percent$/);
  await expect(dialog.getByRole("button", { name: "Green" })).toHaveAttribute("aria-pressed", "false");
  const preview = await dialog.locator(".list-name-field .status-dot").evaluate(element => getComputedStyle(element).backgroundColor);
  await custom.click();
  await expect.poll(async () => (await dialog.boundingBox())!.height).toBeCloseTo(collapsedHeight, 0);
  await expect(custom).toHaveCSS("background-color", preview);
  await dialog.getByLabel(/List name/).fill("Blocked");
  await dialog.getByRole("button", { name: "Create list", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const dot = list(page, "Blocked").locator(".status-dot");
  await expect(dot).toHaveCSS("background-color", preview);
  const saved = boardState.columns.at(-1)!.color;
  expect(saved).toMatch(/^#[0-9a-f]{6}$/);
  await page.reload();
  await expect(list(page, "Blocked").locator(".status-dot")).toHaveCSS("background-color", preview);
  await expect(list(page, "Planned").locator(".status-dot")).toHaveCSS("background-color", "rgb(121, 189, 240)");
});

// List dragging (issue #53): the header's free space, right of the card count, grabs the list. Lists keep
// their own lanes; on this three-lane screen the seeded board shows [Ideas, In review], [Planned, Done], [In progress].
async function headerGrab(page: Page, name: string) {
  const count = (await list(page, name).locator(".column-count").boundingBox())!;
  return { x: count.x + count.width + 12, y: count.y + count.height / 2 };
}
const lanes = (boardState: { columns: { id: string; lane: number }[] }) =>
  [0, 1, 2].map(lane => boardState.columns.filter(column => column.lane === lane).map(column => column.id));
const boxes = (page: Page, names: string[]) => Promise.all(names.map(name => list(page, name).boundingBox()));

async function pickUp(page: Page, name: string) {
  const from = await headerGrab(page, name);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y, { steps: 3 });
  await expect(list(page, name)).toHaveClass(/is-list-dragging/);
}

test("drops a list between two lists of another lane without moving other lanes (issue #53)", async ({ page, boardState }, info) => {
  test.skip(page.viewportSize()!.width <= 700, "Narrow screens use touch; see the mobile case");
  // A mouse on the name selects or edits it, like a card title (issue #60): pressing it and moving does not pick up the list.
  const name = list(page, "Ideas").getByRole("heading", { name: "Ideas", level: 2, exact: true });
  const nameBox = (await name.boundingBox())!;
  await page.mouse.move(nameBox.x + 5, nameBox.y + 5);
  await page.mouse.down();
  await page.mouse.move(nameBox.x + 40, nameBox.y + 40, { steps: 4 });
  await expect(page.locator(".list-drag-preview")).toHaveCount(0);
  await page.mouse.up();

  const untouched = await boxes(page, ["Planned", "In progress"]);
  await expect(list(page, "Done").locator(".column-header")).toHaveCSS("cursor", "grab");
  await pickUp(page, "Done");
  await expect(page.locator(".list-drag-preview")).toBeVisible();
  // Aim through the gap between Ideas and In review: the marker appears above In review.
  const [ideas] = await boxes(page, ["Ideas"]);
  await page.mouse.move(ideas!.x + ideas!.width / 2, ideas!.y + ideas!.height + 7, { steps: 10 });
  await expect(list(page, "In review")).toHaveClass(/list-drop-target/);
  await expect(page.locator(".list-drop-target, .lane-drop-end")).toHaveCount(1);
  await expect(list(page, "In review")).not.toHaveClass(/is-over/);
  await page.screenshot({ path: info.outputPath("list-drag.png") });
  await page.mouse.up();
  await expect(page.locator(".drag-preview")).toHaveCount(0);
  await expect.poll(() => lanes(boardState)).toEqual([["ideas", "done", "review"], ["planned"], ["progress"]]);
  expect(await boxes(page, ["Planned", "In progress"])).toEqual(untouched);
  await page.reload();
  await expect(list(page, "Done")).toBeVisible();
  const [kept, after] = await boxes(page, ["Done", "Ideas"]);
  expect(kept!.x).toBeCloseTo(after!.x, 0);
  expect(kept!.y).toBeGreaterThan(after!.y);
});

test("drops a list at the bottom of a shorter lane (issue #53)", async ({ page, boardState }) => {
  test.skip(page.viewportSize()!.width <= 700, "Narrow screens use touch; see the mobile case");
  await pickUp(page, "Ideas");
  const [progress] = await boxes(page, ["In progress"]);
  await page.mouse.move(progress!.x + progress!.width / 2, progress!.y + progress!.height + 60, { steps: 10 });
  await expect(page.locator(".lane-drop-end")).toHaveCount(1);
  await expect(page.locator(".list-drop-target")).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => lanes(boardState)).toEqual([["review"], ["planned", "done"], ["progress", "ideas"]]);
});

test("moves a list by keyboard within its lane and to the lane's end (issue #53)", async ({ page, boardState }) => {
  test.skip(page.viewportSize()!.width <= 700, "Lane movement needs several lanes");
  const header = page.getByRole("group", { name: "Ideas", exact: true });
  const live = page.getByRole("status").and(page.locator("[aria-live=assertive]"));
  await header.focus();
  await page.keyboard.press("Space");
  await expect(list(page, "Ideas")).toHaveClass(/is-list-dragging/);
  await expect(live).toHaveText("Picked up list Ideas in lane 1, position 1 of 2.");
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve)));
  // Just above In review is where Ideas already is: no marker, no change.
  await page.keyboard.press("ArrowDown");
  await expect(live).toHaveText("No change. List Ideas remains in lane 1, position 1 of 2.");
  await expect(page.locator(".list-drop-target, .lane-drop-end")).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".lane-drop-end")).toHaveCount(1);
  await expect(live).toHaveText("Moving list Ideas to lane 1, position 2 of 2.");
  await page.keyboard.press("Space");
  await expect.poll(() => lanes(boardState)).toEqual([["review", "ideas"], ["planned", "done"], ["progress"]]);
  await expect(header).toBeFocused();
});

test("tapping a list name edits it, and a long press on the name still drags the list (issue #60)", async ({ page, boardState }, info) => {
  test.skip(info.project.name !== "mobile", "Uses Chromium touch input");
  await page.setViewportSize({ width: 390, height: 900 });
  const name = list(page, "In review").getByRole("heading", { name: "In review", level: 2, exact: true });
  await name.tap();
  const editor = page.getByRole("textbox", { name: "Column name", exact: true });
  await expect(editor).toBeFocused();
  await editor.fill("Review");
  await editor.press("Enter");
  await expect(list(page, "Review")).toBeVisible();
  expect(boardState.columns.find(column => column.id === "review")!.name).toBe("Review");

  const sensor = await page.context().newCDPSession(page);
  const box = (await list(page, "Review").getByRole("heading", { name: "Review", level: 2, exact: true }).boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await sensor.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
  await expect(list(page, "Review")).toHaveClass(/is-list-dragging/);
  const target = (await list(page, "Ideas").locator(".column-header").boundingBox())!;
  for (const step of [0.25, 0.5, 0.75, 1]) {
    await sensor.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x, y: from.y + (target.y + 10 - from.y) * step }] });
  }
  await sensor.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(() => lanes(boardState)).toEqual([["review", "ideas"], ["planned", "done"], ["progress"]]);
  // The drag ends without opening the editor.
  await expect(editor).toHaveCount(0);
});

test("long-pressing a list header moves the list on touch screens (issue #53)", async ({ page, boardState }, info) => {
  test.skip(info.project.name !== "mobile", "Uses Chromium touch input");
  // Tall enough that the second list's header is on screen, as in the card touch test.
  await page.setViewportSize({ width: 390, height: 900 });
  const sensor = await page.context().newCDPSession(page);
  // One lane shows lane 1 first: Ideas, In review, then the other lanes.
  const from = await headerGrab(page, "In review");
  await sensor.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
  await expect(list(page, "In review")).toHaveClass(/is-list-dragging/);
  const target = (await list(page, "Ideas").locator(".column-header").boundingBox())!;
  for (const step of [0.25, 0.5, 0.75, 1]) {
    await sensor.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x, y: from.y + (target.y + 10 - from.y) * step }] });
  }
  await expect(list(page, "Ideas")).toHaveClass(/list-drop-target/);
  await sensor.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(() => lanes(boardState)).toEqual([["review", "ideas"], ["planned", "done"], ["progress"]]);
});
