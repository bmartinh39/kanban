import { getBoardRepository } from "../../server/db";
import { boardError, boardParameter, json } from "../../server/board-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `?board=<id>` reads that board; without it, the default top-level board (issue #76). */
export function GET(request?: Request) {
  try { return json(getBoardRepository().read(boardParameter(request))); }
  catch (error) { return boardError(error); }
}
