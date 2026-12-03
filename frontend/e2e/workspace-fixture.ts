import { test as base } from "@playwright/test";
import { initialBoard, type Column } from "../app/board-state";
import { applyWorkspaceCommands, type BoardSnapshot, type Workspace } from "../app/board-commands";
import type { AssistantWorkspace } from "../app/assistant-commands";

// A controlled workspace (issue #77) that applies saves with the server's own rules; no shared database.
export type ControlledWorkspace = { boards: Workspace; revision: number; outline?: (current: string) => AssistantWorkspace };
export const test = base.extend<{ workspace: ControlledWorkspace }>({
  workspace: async ({}, provide) => { await provide({ boards: new Map([["main", { cardId: null, title: "Project board", columns: structuredClone(initialBoard) }]]), revision: 0 }); },
  page: async ({ page, workspace }, provide) => {
    const topLevel = () => [...workspace.boards].filter(([, board]) => board.cardId === null).map(([id, board]) => ({ id, title: board.title! }));
    // Without `?board`, the first top-level board; with none left, an empty workspace (issue #13).
    const snapshot = (id?: string): BoardSnapshot => {
      if (id === undefined) return { columns: [], revision: workspace.revision, boards: [] };
      const path: NonNullable<BoardSnapshot["path"]> = [];
      for (let at: string | undefined = id; at;) {
        const cardId: string | null = workspace.boards.get(at)!.cardId;
        const parent: [string, { columns: Column[] }] | undefined = cardId ? [...workspace.boards].find(([, board]) => board.columns.some(column => column.cards.some(card => card.id === cardId))) : undefined;
        const title = parent ? parent[1].columns.flatMap(column => column.cards).find(card => card.id === cardId)!.title : workspace.boards.get(at)!.title!;
        path.unshift(cardId ? { boardId: at, title, cardId } : { boardId: at, title });
        at = parent?.[0];
      }
      // Cards carry the board they own, as the server reports them.
      const owned = new Map([...workspace.boards].filter(([, board]) => board.cardId).map(([boardId, board]) => [board.cardId!, boardId]));
      const columns = workspace.boards.get(id)!.columns.map(column => ({ ...column, cards: column.cards.map(card =>
        owned.has(card.id) ? { ...card, boardId: owned.get(card.id) } : card) }));
      return { columns, revision: workspace.revision, path, boards: topLevel() };
    };
    // What the server sends the assistant with each plan (issue #78): every board's lists and card titles.
    workspace.outline = current => ({ current, boards: [...workspace.boards].map(([id, board]) => {
      const { columns, path } = snapshot(id);
      return { id, path: path!.map(item => item.title), ...(board.cardId && { cardId: board.cardId }),
        columns: columns.map(({ id, name, lane, cards }) => ({ id, name, lane, cards: cards.map(({ id, title, boardId }) => boardId ? { id, title, boardId } : { id, title }) })) };
    }) });
    await page.route(/\/api\/board(\/actions)?(\?.*)?$/, async route => {
      const url = new URL(route.request().url());
      const named = url.searchParams.get("board") ?? undefined;
      if (named !== undefined && !workspace.boards.has(named)) return route.fulfill({ status: 404, json: { error: "This board no longer exists." } });
      if (url.pathname === "/api/board/actions") {
        const body = route.request().postDataJSON();
        if (body.revision !== workspace.revision) return route.fulfill({ status: 409, json: { error: "The board changed. Reload and retry." } });
        workspace.boards = applyWorkspaceCommands(workspace.boards, named ?? topLevel()[0]?.id ?? "", body.actions);
        workspace.revision++;
      }
      await route.fulfill({ json: snapshot(named ?? topLevel()[0]?.id) });
    });
    await provide(page);
  },
});
