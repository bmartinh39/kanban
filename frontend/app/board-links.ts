import type { MouseEvent } from "react";

/** A board's own URL (issue #77). The default top-level board is `/`; others are `/?board=<id>`. */
export const boardHref = (boardId?: string) => boardId ? `/?board=${encodeURIComponent(boardId)}` : "/";

/** Board links stay real links (new tab, copy link); a plain click opens the board in place instead. */
export function openInPlace(event: MouseEvent<HTMLAnchorElement>, open: () => void) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  open();
}
