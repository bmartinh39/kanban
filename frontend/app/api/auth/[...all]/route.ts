import { getAuth } from "../../../server/auth";

export const runtime = "nodejs";

/** Better Auth's endpoints (issue #91): sign-up, sign-in, sign-out, session, password reset, guests. */
export const GET = (request: Request) => getAuth().handler(request);

/**
 * Better Auth's guest plugin (issue #94) looks up the browser's session after every sign-in and sign-up; a dead
 * one (expired, signed out elsewhere) makes it clear the session cookie, replacing the new one. So sign-in and
 * sign-up drop a dead session's cookies first.
 */
export async function POST(request: Request) {
  const { pathname } = new URL(request.url);
  if (!/\/api\/auth\/sign-(in|up)\//.test(pathname) || !request.headers.get("cookie")) return getAuth().handler(request);
  if (await getAuth().api.getSession({ headers: request.headers })) return getAuth().handler(request);
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  return getAuth().handler(new Request(request.url, { method: "POST", headers, body: await request.text() }));
}
