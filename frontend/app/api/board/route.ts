import { getBoardRepository } from "../../server/db";
import { requireUser } from "../../server/auth";
import { boardError, boardParameter, json } from "../../server/board-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `?board=<id>` reads that board; without it, the default top-level board (issue #76). Only the user's own (#91, #92). */
export async function GET(request?: Request) {
  try {
    const user = await requireUser(request);
    return json(getBoardRepository(user.id).read(boardParameter(request)));
  }
  catch (error) { return boardError(error); }
}
