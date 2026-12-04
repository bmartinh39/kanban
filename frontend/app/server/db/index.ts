import "server-only";
import { openDatabase } from "./connection";
import { boardRepository } from "./repository";

const globalDb = globalThis as typeof globalThis & { kanbanDatabase?: ReturnType<typeof openDatabase> };
/** One connection per server process, shared by the board and accounts (issue #91), kept across hot reloads. */
export const getDatabase = () => globalDb.kanbanDatabase ??= openDatabase();
// The signed-in user's boards (issue #92). Use the current command handlers after a hot reload.
export const getBoardRepository = (userId: string) => boardRepository(getDatabase(), userId);
