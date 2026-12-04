import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import Home from "../app/page";

describe("board interface", () => {
  it.each(["Cancel", "Close dialog", "backdrop", "Escape"])("cancels card deletion with %s without saving", async method => {
    const user = userEvent.setup();
    render(<Home />);
    const trigger = await screen.findByRole("button", { name: "Delete Give the homepage a fresh start" });
    await user.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Delete this card?" });
    expect(dialog).toHaveTextContent("Give the homepage a fresh start");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(screen.getAllByRole("article")).toHaveLength(12);
    if (method === "backdrop") fireEvent.click(dialog);
    else if (method === "Escape") fireEvent(dialog, new Event("cancel", { bubbles: true }));
    else await user.click(within(dialog).getByRole("button", { name: method }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getAllByRole("article")).toHaveLength(12);
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url !== "/api/account")).toHaveLength(1);
  });
  it("confirms populated list deletion, cancels without changes, then deletes its cards too", async () => {
    const user = userEvent.setup();
    render(<Home />);
    await user.click(await screen.findByRole("button", { name: "Delete list Ideas" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this list?" });
    expect(dialog).toHaveTextContent("also deletes its 3 cards");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getAllByRole("article")).toHaveLength(12);
    await user.click(screen.getByRole("button", { name: "Delete list Ideas" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete list" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Ideas column" })).not.toBeInTheDocument());
    expect(screen.getAllByRole("article")).toHaveLength(9);
    expect(screen.getAllByRole("region", { name: / column$/ })).toHaveLength(4);
  });
  it("confirms empty list deletion before changing the board", async () => {
    const user = userEvent.setup();
    render(<Home />);
    await user.click(await screen.findByRole("button", { name: "Add list" }));
    await user.type(screen.getByLabelText(/List name/), "Empty{Enter}");
    await user.click(await screen.findByRole("button", { name: "Delete list Empty" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Delete the empty list Empty?");
    expect(screen.getByRole("region", { name: "Empty column" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Delete list" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Empty column" })).not.toBeInTheDocument());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Empty column" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(12);
  });
  it("validates list names, creates an empty sixth list, renames it and adds a card", async () => {
    const user = userEvent.setup();
    render(<Home />);
    await user.click(await screen.findByRole("button", { name: "Add list" }));
    const name = screen.getByLabelText(/List name/);
    expect(name).toHaveFocus();
    expect(screen.getByRole("button", { name: "Create list" })).toBeDisabled();
    await user.type(name, "   ");
    fireEvent.submit(name.closest("form")!);
    expect(screen.getAllByRole("region", { name: / column$/ })).toHaveLength(5);
    await user.clear(name);
    await user.type(name, "  Released  {Enter}");
    const list = await screen.findByRole("region", { name: "Released column" });
    expect(within(list).queryAllByRole("article")).toHaveLength(0);
    expect(screen.getAllByRole("region", { name: / column$/ })).toHaveLength(6);
    expect(screen.getAllByRole("article")).toHaveLength(12);
    await user.click(within(list).getByRole("heading", { name: "Released", level: 2 }));
    await user.clear(screen.getByLabelText("Column name"));
    await user.type(screen.getByLabelText("Column name"), "Shipped{Enter}");
    await user.click(within(list).getByRole("button", { name: "Add a card" }));
    await user.type(screen.getByLabelText(/Title/), "New task{Enter}");
    expect(within(list).getByRole("heading", { name: "New task" })).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(13);
  });
  it.each(["Cancel", "Close dialog", "backdrop", "Escape"])("cancels list creation with %s", async method => {
    const user = userEvent.setup();
    render(<Home />);
    await user.click(await screen.findByRole("button", { name: "Add list" }));
    await user.type(screen.getByLabelText(/List name/), "Discarded");
    if (method === "backdrop") fireEvent.click(screen.getByRole("dialog"));
    else if (method === "Escape") fireEvent(screen.getByRole("dialog"), new Event("cancel", { bubbles: true }));
    else await user.click(screen.getByRole("button", { name: method }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getAllByRole("region", { name: / column$/ })).toHaveLength(5);
  });
  it("renders exactly five populated columns", async () => {
    render(<Home />);
    await screen.findByRole("heading", { name: "Ideas", level: 2 });
    expect(screen.getAllByRole("region", { name: / column$/ })).toHaveLength(5);
    expect(screen.getAllByRole("article")).toHaveLength(12);
  });
  it("announces the picked-up card title and its current position", async () => {
    const user = userEvent.setup();
    render(<Home />);
    await screen.findByRole("heading", { name: "Ideas", level: 2 });
    const handle = screen.getByRole("article", { name: "Give the homepage a fresh start" });
    handle.focus();
    await user.keyboard("[Space]");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Picked up Give the homepage a fresh start in Ideas, position 1 of 3.",
    );
    await user.keyboard("[Space]");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Dropped Give the homepage a fresh start in Ideas, position 1 of 3.",
    );
  });
  it("creates a list with the color chosen from the swatches or the wheel (issue #51)", async () => {
    const user = userEvent.setup();
    render(<Home />);
    await user.click(await screen.findByRole("button", { name: "Add list" }));
    // A sixth list defaults to the sixth swatch.
    expect(screen.getByRole("button", { name: "Green" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Coral" }));
    expect(screen.getByRole("button", { name: "Coral" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Green" })).toHaveAttribute("aria-pressed", "false");
    // The wheel stays collapsed behind the Custom color swatch until it is opened (issue #59).
    const custom = screen.getByRole("button", { name: "Custom color" });
    const wheel = screen.getByRole("slider", { name: "Color wheel" });
    expect(custom).toHaveAttribute("aria-expanded", "false");
    expect(wheel.parentElement).toHaveAttribute("inert");
    await user.click(custom);
    expect(custom).toHaveAttribute("aria-expanded", "true");
    expect(wheel.parentElement).not.toHaveAttribute("inert");
    wheel.focus();
    await user.keyboard("{ArrowRight}{Shift>}{ArrowDown}{/Shift}");
    // Coral sits at hue 352; turning the wheel and lowering saturation leaves the swatches.
    expect(wheel).toHaveAttribute("aria-valuetext", "Hue 357 degrees, saturation 65 percent");
    expect(screen.getByRole("button", { name: "Coral" })).toHaveAttribute("aria-pressed", "false");
    // Collapsing keeps the custom color, shown on the Custom color swatch.
    await user.click(custom);
    expect(custom).toHaveAttribute("aria-expanded", "false");
    expect(custom).toHaveClass("is-selected");
    await user.type(screen.getByLabelText(/List name/), "Blocked{Enter}");
    const list = await screen.findByRole("region", { name: "Blocked column" });
    const fetcher = vi.mocked(fetch);
    const saved = JSON.parse(fetcher.mock.calls.at(-1)![1]!.body as string).actions[0];
    expect(saved).toMatchObject({ type: "create-list", name: "Blocked", color: expect.stringMatching(/^#[0-9a-f]{6}$/) });
    expect(saved.color).not.toBe("#f07a8a");
    expect(list.querySelector<HTMLElement>(".status-dot")!.style.background).not.toBe("");
  });
  it("picks up a list from its header, shows its floating copy, and cancels in place (issue #53)", async () => {
    const user = userEvent.setup();
    render(<Home />);
    const header = await screen.findByRole("group", { name: "Ideas" });
    // A mouse on the name or a press on the buttons leaves the list alone; the free space starts a pointer drag.
    fireEvent.mouseDown(within(header).getByRole("heading", { name: "Ideas" }));
    fireEvent.touchStart(within(header).getByRole("button", { name: "Delete list Ideas" }), { touches: [{ clientX: 0, clientY: 0 }] });
    fireEvent.mouseDown(header, { button: 0 });
    fireEvent.mouseUp(header);
    fireEvent.touchStart(header, { touches: [{ clientX: 0, clientY: 0 }] });
    fireEvent.touchEnd(header);
    header.focus();
    await user.keyboard("[Space]");
    expect(document.querySelector(".list-drag-preview")).toHaveTextContent("Ideas");
    // jsdom has no layout, so cancel rather than drop; browser tests cover real targets.
    // With no measured width the board shows one lane, which Ideas leads.
    await user.keyboard("{Escape}");
    expect(screen.getByRole("status")).toHaveTextContent("Cancelled moving list Ideas. It remains in lane 1, position 1 of 5.");
    expect(document.querySelector(".list-drag-preview")).toBeNull();
    expect(screen.getAllByRole("region", { name: / column$/ })[0]).toHaveAccessibleName("Ideas column");
  });
  it("types a space while editing a card instead of picking the card up", async () => {
    const user = userEvent.setup();
    render(<Home />);
    await user.click(await screen.findByRole("heading", { name: "Give the homepage a fresh start" }));
    const title = screen.getByLabelText("Title for Give the homepage a fresh start");
    await user.type(title, " x");
    expect(title).toHaveValue("Give the homepage a fresh start x");
    expect(screen.getByRole("article", { name: "Give the homepage a fresh start" })).not.toHaveClass("is-dragging");
  });
  it("validates card creation, saves title and details, and updates the selected column", async () => {
    const user = userEvent.setup();
    render(<Home />);
    await screen.findByRole("heading", { name: "Ideas", level: 2 });
    const column = screen.getByRole("region", { name: "Planned column" });
    await user.click(within(column).getByRole("button", { name: "Add a card" }));
    expect(screen.getByRole("button", { name: "Add card" })).toBeDisabled();
    // The + leads every add button's label (issue #71).
    for (const name of ["Add list", "Add a card", "Add card"]) {
      expect(screen.getAllByRole("button", { name, hidden: true })[0].firstChild?.nodeName).toBe("svg");
    }
    await user.type(screen.getByLabelText(/Title/), "   ");
    expect(screen.getByRole("button", { name: "Add card" })).toBeDisabled();
    await user.clear(screen.getByLabelText(/Title/));
    await user.type(screen.getByLabelText(/Title/), "  Test task  ");
    await user.type(screen.getByLabelText(/Details/), "Useful context");
    await user.click(screen.getByRole("button", { name: "Add card" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(within(column).getByRole("heading", { name: "Test task" })).toBeInTheDocument();
    expect(within(column).getByText("Useful context")).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(13);
  });
  it("supports title-only cards", async () => {
    const user = userEvent.setup();
    render(<Home />);
    await screen.findByRole("heading", { name: "Ideas", level: 2 });
    await user.click(screen.getAllByRole("button", { name: "Add a card" })[0]);
    await user.type(screen.getByLabelText(/Title/), "Title only");
    await user.click(screen.getByRole("button", { name: "Add card" }));
    expect(screen.getByRole("heading", { name: "Title only" })).toBeInTheDocument();
  });
  it.each(["Cancel", "Close dialog", "backdrop", "Escape"])("cancels creation with %s without adding a card", async method => {
    const user = userEvent.setup();
    render(<Home />);
    await screen.findByRole("heading", { name: "Ideas", level: 2 });
    await user.click(screen.getAllByRole("button", { name: "Add a card" })[0]);
    await user.type(screen.getByLabelText(/Title/), "Do not save");
    if (method === "backdrop") fireEvent.click(screen.getByRole("dialog"));
    else if (method === "Escape") fireEvent(screen.getByRole("dialog"), new Event("cancel", { bubbles: true }));
    else await user.click(screen.getByRole("button", { name: method }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(12);
  });
  it("renames a list in place like a card title, keeping the name when blank or cancelled (issue #60)", async () => {
    const user = userEvent.setup();
    render(<Home />);
    const fetcher = vi.mocked(fetch);
    await user.click(await screen.findByRole("heading", { name: "Ideas", level: 2 }));
    const name = () => screen.getByRole("textbox", { name: "Column name" });
    expect(name()).toHaveFocus();
    expect(name()).toHaveValue("Ideas");
    expect(screen.queryByRole("button", { name: /^Rename / })).not.toBeInTheDocument();
    const calls = fetcher.mock.calls.length;
    await user.clear(name());
    await user.type(name(), "  {Enter}");
    expect(screen.getByRole("heading", { name: "Ideas", level: 2 })).toHaveFocus();
    await user.click(screen.getByRole("heading", { name: "Ideas", level: 2 }));
    await user.type(name(), " discarded{Escape}");
    expect(screen.getByRole("heading", { name: "Ideas", level: 2 })).toHaveFocus();
    expect(fetcher.mock.calls.length).toBe(calls);

    await user.keyboard("{Enter}");
    await user.clear(name());
    await user.type(name(), "Backlog{Enter}");
    expect(await screen.findByRole("region", { name: "Backlog column" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Backlog", level: 2 })).toHaveFocus());
    await user.click(screen.getByRole("heading", { name: "Backlog", level: 2 }));
    await user.type(name(), " soon");
    await user.click(document.body);
    expect(await screen.findByRole("region", { name: "Backlog soon column" })).toBeInTheDocument();
    expect(fetcher.mock.calls.length).toBe(calls + 2);
    expect(screen.getAllByRole("region", { name: / column$/ })).toHaveLength(5);
  });
  it("deletes intended cards and exposes an empty-column state", async () => {
    const user = userEvent.setup();
    render(<Home />);
    await screen.findByRole("heading", { name: "Ideas", level: 2 });
    const done = screen.getByRole("region", { name: "Done column" });
    for (const article of within(done).getAllByRole("article")) {
      await user.click(within(article).getByRole("button", { name: /^Delete / }));
      await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete card" }));
      await waitFor(() => expect(article).not.toBeInTheDocument());
    }
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(within(done).queryAllByRole("article")).toHaveLength(0);
    expect(within(done).getByText("Drop a card here or add one below.")).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(10);
  });
  it("keeps keyboard focus within the creation dialog in both directions", async () => {
    const user = userEvent.setup();
    render(<Home />);
    await screen.findByRole("heading", { name: "Ideas", level: 2 });
    await user.click(screen.getAllByRole("button", { name: "Add a card" })[0]);
    expect(screen.getByLabelText(/Title/)).toHaveFocus();
    const close = screen.getByRole("button", { name: "Close dialog" });
    close.focus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(close).toHaveFocus();
    await user.type(screen.getByLabelText(/Title/), "Task");
    screen.getByRole("button", { name: "Add card" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(close).toHaveFocus();
  });
});
