import "server-only";
import { guestLimits, userLimits } from "../../limits";
import { openDatabase } from "./connection";
import { boardRepository, countAssistantRequest } from "./repository";

type Owner = { id: string; role?: string | null; isAnonymous?: boolean | null };

const globalDb = globalThis as typeof globalThis & { kanbanDatabase?: ReturnType<typeof openDatabase> };
/** One connection per server process, shared by the board and accounts (issue #91), kept across hot reloads. */
export const getDatabase = () => globalDb.kanbanDatabase ??= openDatabase();
/** The user's usage limits (issue #96): none for admins, stricter ones for guests. */
export const limitsFor = (user: Owner) => user.role === "admin" ? null : user.isAnonymous ? guestLimits : userLimits;
// The signed-in user's boards (issue #92). Use the current command handlers after a hot reload.
export const getBoardRepository = (user: Owner) => boardRepository(getDatabase(), user.id, limitsFor(user));
/** Counts an assistant request; false once the user is past today's limit. Admins are not limited (issue #96). */
export const allowAssistantRequest = (user: Owner) => user.role === "admin" || countAssistantRequest(getDatabase(), user.id);
