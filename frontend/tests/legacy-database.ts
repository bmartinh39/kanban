import Database from "better-sqlite3";
import { migrations } from "../app/server/db/connection";
import type { Card } from "../app/board-state";

/**
 * A database exactly as an older release left it (issue #82): only the migrations up to `version` ran, then `seed`
 * writes rows in that version's schema. Never a downgraded current schema, so every migration runs as it would in
 * the field.
 */
export function legacyDatabase(path: string, version: number, seed: (db: Database.Database) => void) {
  const db = new Database(path);
  try {
    db.pragma("foreign_keys = ON");
    for (const migration of migrations.slice(0, version)) db.exec(migration);
    seed(db);
    db.pragma(`user_version = ${version}`);
  } finally { db.close(); }
}

/** Writes a board with the columns every version has; later columns take their migration defaults. */
export function insertBoard(db: Database.Database, columns: { id: string; name: string; cards: Pick<Card, "id" | "title" | "details">[] }[], revision = 0) {
  db.prepare("INSERT INTO board_state (id, revision) VALUES (1, ?)").run(revision);
  const column = db.prepare("INSERT INTO columns (id, name, position) VALUES (?, ?, ?)");
  const card = db.prepare("INSERT INTO cards (id, column_id, title, details, position) VALUES (?, ?, ?, ?, ?)");
  columns.forEach((item, position) => {
    column.run(item.id, item.name, position);
    item.cards.forEach((entry, index) => card.run(entry.id, item.id, entry.title, entry.details, index));
  });
}
