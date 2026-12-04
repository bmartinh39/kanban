import { getAuth } from "../../../server/auth";

export const runtime = "nodejs";

/** Better Auth's endpoints (issue #91): sign-up, sign-in, sign-out, session, password reset. */
export const GET = (request: Request) => getAuth().handler(request);
export const POST = GET;
