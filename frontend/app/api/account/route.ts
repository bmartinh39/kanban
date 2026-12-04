import { currentUser, getAuth } from "../../server/auth";
import { json } from "../../server/board-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Who is signed in (issue #93), including the dev user from DEV_AUTO_SIGN_IN; 401 when nobody is. `guest` marks a
 * guest demo (issue #94). The page calls this on every visit, so it also renews the session cookie, at most daily:
 * a session lasts 30 days from the last visit.
 */
export async function GET(request: Request) {
  const { headers, response } = await getAuth().api.getSession({ headers: request.headers, returnHeaders: true });
  const user = response?.user ?? await currentUser(request);
  if (!user) return json({ error: "Sign in to continue." }, 401);
  const reply = json({ id: user.id, username: user.username ?? null, email: user.email, guest: !!user.isAnonymous });
  for (const cookie of headers.getSetCookie()) reply.headers.append("set-cookie", cookie);
  return reply;
}
