import { googleCredentials } from "../../../server/auth";
import { json } from "../../../server/board-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Which outside sign-in providers are set up (issue #95), so the sign-in screens offer only working ones. */
export function GET() {
  return json({ google: !!googleCredentials() });
}
