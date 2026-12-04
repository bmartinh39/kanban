import type Database from "better-sqlite3";

/**
 * Deletes guests (issue #94) with no live session, with their boards. A session lasts 30 days from the last visit,
 * renewed at most daily, so a guest goes after 30 days without a visit. Returns how many went.
 */
export function deleteExpiredGuests(db: Database.Database, now = new Date()) {
  return db.prepare(`DELETE FROM "user" WHERE "isAnonymous" = 1 AND NOT EXISTS
    (SELECT 1 FROM session WHERE session."userId" = "user".id AND session."expiresAt" > ?)`).run(now.toISOString()).changes;
}
