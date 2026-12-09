import { validRevision } from "../../../board-commands";
import { requireUser } from "../../../server/auth";
import { boardError, boardParameter, HttpError, json, readBody } from "../../../server/board-http";
import { getBoardRepository } from "../../../server/db";

export const runtime = "nodejs";

/** `?board=<id>` saves to that board; without it, the default top-level board (issue #76). Only the user's own (#91, #92), within their limits (#96). */
export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = await readBody(request);
    if (!validRevision(body.revision)) throw new HttpError(400, "Send a valid board revision.");
    return json(getBoardRepository(user).mutate(body.revision, body.actions, boardParameter(request)));
  } catch (error) { return boardError(error); }
}
