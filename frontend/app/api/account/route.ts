import { requireUser } from "../../server/auth";
import { boardError, json } from "../../server/board-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Who is signed in (issue #93), including the dev user from DEV_AUTO_SIGN_IN; 401 when nobody is. */
export async function GET(request: Request) {
  try {
    const { id, username, email } = await requireUser(request);
    return json({ id, username, email });
  } catch (error) { return boardError(error); }
}
