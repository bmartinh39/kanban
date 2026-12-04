import type Database from "better-sqlite3";
import { openDatabase } from "../app/server/db/connection";
import { addDummyBoard } from "../app/server/db/repository";

/** The account most tests act as; `boardRepository(db, testUser)` reads its boards. */
export const testUser = "user";

/** An account as Better Auth stores it (issue #91), with its id as name and username. */
export function insertUser(db: Database.Database, id: string, role: string | null = null) {
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt", username, role) VALUES (?, ?, ?, 0, ?, ?, ?, ?)`)
    .run(id, id, `${id}@example.com`, now, now, id, role);
}

/** A migrated database whose test user owns the dummy board with the dummy data's own ids (issue #92). */
export function seededDatabase(path = ":memory:") {
  const db = openDatabase(path, true);
  insertUser(db, testUser);
  addDummyBoard(db, testUser, id => id);
  return db;
}
