import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Home from "../app/page";
import { initialBoard, type Column } from "../app/board-state";
import type { BoardSnapshot } from "../app/board-commands";

// A controlled workspace (issue #77): the Ideas card "c1" owns board "b1", which is empty.
const wedding = "Give the homepage a fresh start";
let boards: Map<string, Column[]>;
let revision: number;
const top = { boardId: "main", title: "Project board" };
const snapshot = (id: string): BoardSnapshot => ({ columns: boards.get(id)!, revision, boards: [{ id: "main", title: "Project board" }],
  path: id === "main" ? [top] : [top, { boardId: id, title: cardTitle(id), cardId: owner(id) }] });
const owners = new Map<string, string>();
const owner = (id: string) => owners.get(id)!;
const cardTitle = (id: string) => boards.get("main")!.flatMap(column => column.cards).find(card => card.id === owner(id))!.title;

function workspace() {
  const main = structuredClone(initialBoard);
  main[0].cards[0].boardId = "b1";
  boards = new Map([["main", main], ["b1", []]]);
  owners.clear();
  owners.set("b1", "c1");
  revision = 0;
  return vi.fn(async (url: string, options?: RequestInit) => {
    const { pathname, searchParams } = new URL(url, "http://localhost");
    if (pathname === "/api/account") return Response.json({ id: "user", username: "tester", email: "tester@example.com" });
    const id = searchParams.get("board") ?? "main";
    if (!boards.has(id)) return Response.json({ error: "This board no longer exists." }, { status: 404 });
    if (pathname === "/api/board") return Response.json(snapshot(id));
    const body = JSON.parse(options!.body as string);
    for (const action of body.actions) {
      const main = boards.get("main")!;
      const card = main.flatMap(column => column.cards).find(item => item.id === action.cardId)!;
      if (action.type === "create-board") {
        card.boardId = action.boardId;
        boards.set(action.boardId, []);
        owners.set(action.boardId, card.id);
      }
      if (action.type === "edit") card.title = action.title;
    }
    revision++;
    return Response.json(snapshot(id));
  });
}

let fetcher: ReturnType<typeof workspace>;
beforeEach(() => {
  window.history.replaceState(null, "", "/");
  fetcher = workspace();
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => window.history.replaceState(null, "", "/"));

describe("nested boards", () => {
  it("offers + Board on cards without a board and opens a card's board in place", async () => {
    const user = userEvent.setup();
    render(<Home />);
    expect(await screen.findByRole("button", { name: "Create a board for A small moment of delight" })).toBeInTheDocument();
    const open = screen.getByRole("link", { name: `Open board ${wedding}` });
    expect(open).toHaveAttribute("href", "/?board=b1");
    await user.click(open);

    const title = await screen.findByRole("heading", { level: 1, name: wedding });
    expect(window.location.search).toBe("?board=b1");
    expect(title).toHaveFocus();
    expect(document.title).toBe(`Forma | ${wedding}`);
    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(breadcrumb).getAllByText(wedding)[0].closest("li")).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { name: "This board is empty" })).toBeInTheDocument();
    expect(screen.getByText(`Add a list to start organizing ${wedding}.`)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Add list" })).toHaveLength(1);

    await user.click(within(breadcrumb).getAllByRole("link", { name: "Project board" })[0]);
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(12));
    expect(window.location.search).toBe("?board=main");
    expect(screen.getByRole("heading", { level: 1, name: "Project board" })).toHaveFocus();
  });

  it("creates a board for a card, then opens it", async () => {
    const user = userEvent.setup();
    render(<Home />);
    await user.click(await screen.findByRole("button", { name: "Create a board for A small moment of delight" }));
    expect(await screen.findByRole("heading", { level: 1, name: "A small moment of delight" })).toBeInTheDocument();
    const save = JSON.parse(fetcher.mock.calls.find(([url]) => url === "/api/board/actions")![1]!.body as string);
    expect(save.actions).toEqual([{ type: "create-board", cardId: "c2", boardId: expect.any(String) }]);
    expect(window.location.search).toBe(`?board=${save.actions[0].boardId}`);
  });

  it("follows Back and Forward to the board in the URL", async () => {
    window.history.replaceState(null, "", "/?board=b1");
    render(<Home />);
    expect(await screen.findByRole("heading", { level: 1, name: wedding })).toBeInTheDocument();
    window.history.pushState(null, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(12));
  });

  it("renames a nested board by editing its card's title from inside it", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/?board=b1");
    render(<Home />);
    await user.click(await screen.findByRole("heading", { level: 1, name: wedding }));
    const editor = screen.getByRole("textbox", { name: "Board title" });
    await user.clear(editor);
    await user.type(editor, "Wedding{Enter}");
    expect(await screen.findByRole("heading", { level: 1, name: "Wedding" })).toHaveFocus();
    const [url, options] = fetcher.mock.calls.find(([url]) => url.startsWith("/api/board/actions"))!;
    expect(url).toBe("/api/board/actions?board=b1");
    expect(JSON.parse(options!.body as string).actions).toEqual([{ type: "edit", cardId: "c1", title: "Wedding" }]);
  });

  it("shows when a linked board no longer exists, with a way back", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/?board=gone");
    render(<Home />);
    expect(await screen.findByRole("alert")).toHaveTextContent("This board no longer exists.");
    await user.click(screen.getByRole("link", { name: "Go to your boards" }));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(12));
  });

  it("warns that deleting a card or list also deletes its boards", async () => {
    const user = userEvent.setup();
    render(<Home />);
    await user.click(await screen.findByRole("button", { name: `Delete ${wedding}` }));
    let dialog = screen.getByRole("dialog", { name: "Delete this card?" });
    expect(dialog).toHaveTextContent("Its board is deleted too, with every list, card and board inside it.");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Delete A small moment of delight" }));
    dialog = screen.getByRole("dialog", { name: "Delete this card?" });
    expect(within(dialog).getByRole("button", { name: "Delete card" })).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent("Its board");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Delete list Ideas" }));
    dialog = screen.getByRole("dialog", { name: "Delete this list?" });
    expect(dialog).toHaveTextContent(`1 of them has a board, deleted with everything inside: ${wedding}.`);
  });

  it("asks the assistant about the board in view", async () => {
    window.history.replaceState(null, "", "/?board=b1");
    render(<Home />);
    expect(await screen.findByRole("heading", { level: 1, name: wedding })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("What would you like to change?"), "Add a list");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => url === "/api/assistant?board=b1")).toBe(true));
  });
});
