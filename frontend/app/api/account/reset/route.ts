import { getAuth } from "../../../server/auth";
import { json } from "../../../server/board-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The username a password reset link is for (issue #93), so the new-password screen can name it and sign in
 * afterwards. Only the link's holder has the token, and they can reset the password anyway. 404 once it expires
 * or is used.
 */
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token");
  const context = await getAuth().$context;
  const verification = token && await context.internalAdapter.findVerificationValue(`reset-password:${token}`);
  const user = verification && verification.expiresAt > new Date() && await context.internalAdapter.findUserById(verification.value);
  if (!user) return json({ error: "This link has expired or was already used." }, 404);
  return json({ username: (user as { username?: string }).username });
}
