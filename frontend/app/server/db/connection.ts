import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

// Numbered SQL migrations are kept together with the connection for startup and backups.
export const migrations = [
  `CREATE TABLE board_state (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL CHECK (revision >= 0));
   CREATE TABLE columns (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL CHECK (length(trim(name)) > 0), position INTEGER NOT NULL CHECK (position >= 0));
   CREATE TABLE cards (id TEXT PRIMARY KEY NOT NULL, column_id TEXT NOT NULL REFERENCES columns(id), title TEXT NOT NULL CHECK (length(trim(title)) > 0), details TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL CHECK (position >= 0));
   CREATE INDEX columns_position ON columns(position);
   CREATE INDEX cards_column_position ON cards(column_id, position);`,
  `ALTER TABLE cards ADD COLUMN priority TEXT CHECK (priority IN ('low', 'normal', 'medium', 'high', 'urgent', 'critical'));`,
  // Issue #44: four priority levels. Normal becomes Medium and Critical becomes Urgent; a changed board
  // gets a new revision so open tabs reload instead of saving the retired levels.
  `UPDATE board_state SET revision = revision + 1 WHERE EXISTS (SELECT 1 FROM cards WHERE priority IN ('normal', 'critical'));
   CREATE TABLE cards_next (id TEXT PRIMARY KEY NOT NULL, column_id TEXT NOT NULL REFERENCES columns(id), title TEXT NOT NULL CHECK (length(trim(title)) > 0), details TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL CHECK (position >= 0), priority TEXT CHECK (priority IN ('low', 'medium', 'high', 'urgent')));
   INSERT INTO cards_next SELECT id, column_id, title, details, position, CASE priority WHEN 'normal' THEN 'medium' WHEN 'critical' THEN 'urgent' ELSE priority END FROM cards;
   DROP TABLE cards;
   ALTER TABLE cards_next RENAME TO cards;
   CREATE INDEX cards_column_position ON cards(column_id, position);`,
  // Issue #51: lists keep their own dot color. Existing lists keep the color their position gave them.
  `ALTER TABLE columns ADD COLUMN color TEXT NOT NULL DEFAULT '#b0b9c8' CHECK (color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]');
   UPDATE columns SET color = CASE (SELECT count(*) FROM columns AS earlier
     WHERE earlier.position < columns.position OR (earlier.position = columns.position AND earlier.id < columns.id))
     WHEN 1 THEN '#79bdf0' WHEN 2 THEN '#8f98f6' WHEN 3 THEN '#c08cf0' WHEN 4 THEN '#5ccfe6' ELSE '#b0b9c8' END;`,
  // Issue #53: lists keep the lane the user places them in. Existing lists start in the lanes the common
  // three-lane desktop layout dealt them into, in board order.
  `ALTER TABLE columns ADD COLUMN lane INTEGER NOT NULL DEFAULT 0 CHECK (lane >= 0);
   UPDATE columns SET lane = (SELECT count(*) FROM columns AS earlier
     WHERE earlier.position < columns.position OR (earlier.position = columns.position AND earlier.id < columns.id)) % 3;`,
  // Issue #76: nested boards. Every list belongs to a board, and a card owns at most one board, whose title is the
  // card's title. A board without an owning card is top-level; the existing lists move to top-level board "main".
  // Deleting a card or list deletes its boards, recursively. Its IF NOT EXISTS / OR IGNORE guards are no-ops on a
  // real version-5 database; the SQL stays as released because deployed databases may already have run it (#82).
  `CREATE TABLE IF NOT EXISTS boards (id TEXT PRIMARY KEY NOT NULL, card_id TEXT UNIQUE REFERENCES cards(id) ON DELETE CASCADE);
   INSERT OR IGNORE INTO boards (id) VALUES ('main');
   CREATE TABLE columns_next (id TEXT PRIMARY KEY NOT NULL, board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE, name TEXT NOT NULL CHECK (length(trim(name)) > 0), position INTEGER NOT NULL CHECK (position >= 0),
     color TEXT NOT NULL CHECK (color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'), lane INTEGER NOT NULL CHECK (lane >= 0));
   INSERT INTO columns_next (id, board_id, name, position, color, lane) SELECT id, 'main', name, position, color, lane FROM columns;
   CREATE TABLE cards_next (id TEXT PRIMARY KEY NOT NULL, column_id TEXT NOT NULL REFERENCES columns_next(id) ON DELETE CASCADE, title TEXT NOT NULL CHECK (length(trim(title)) > 0), details TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL CHECK (position >= 0), priority TEXT CHECK (priority IN ('low', 'medium', 'high', 'urgent')));
   INSERT INTO cards_next (id, column_id, title, details, position, priority) SELECT id, column_id, title, details, position, priority FROM cards;
   DROP TABLE cards;
   DROP TABLE columns;
   ALTER TABLE columns_next RENAME TO columns;
   ALTER TABLE cards_next RENAME TO cards;
   CREATE INDEX columns_board_position ON columns(board_id, position);
   CREATE INDEX cards_column_position ON cards(column_id, position);`,
  // Issue #13: several top-level boards, each with its own editable title. Nested boards keep their card's title.
  `ALTER TABLE boards ADD COLUMN title TEXT CHECK (title IS NULL OR length(trim(title)) > 0);
   UPDATE boards SET title = 'Project board' WHERE card_id IS NULL;`,
  // Issue #91: accounts and sessions. Better Auth's schema for email/password, username and admin, as its
  // getMigrations generates it; tests/auth.test.ts fails if a Better Auth upgrade expects anything else.
  `CREATE TABLE "user" ("id" text NOT NULL PRIMARY KEY, "name" text NOT NULL, "email" text NOT NULL UNIQUE, "emailVerified" integer NOT NULL, "image" text,
     "createdAt" date NOT NULL, "updatedAt" date NOT NULL, "username" text UNIQUE, "displayUsername" text, "role" text, "banned" integer, "banReason" text, "banExpires" date);
   CREATE TABLE "session" ("id" text NOT NULL PRIMARY KEY, "expiresAt" date NOT NULL, "token" text NOT NULL UNIQUE, "createdAt" date NOT NULL, "updatedAt" date NOT NULL,
     "ipAddress" text, "userAgent" text, "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE, "impersonatedBy" text);
   CREATE TABLE "account" ("id" text NOT NULL PRIMARY KEY, "accountId" text NOT NULL, "providerId" text NOT NULL, "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
     "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date NOT NULL, "updatedAt" date NOT NULL);
   CREATE TABLE "verification" ("id" text NOT NULL PRIMARY KEY, "identifier" text NOT NULL, "value" text NOT NULL, "expiresAt" date NOT NULL, "createdAt" date NOT NULL, "updatedAt" date NOT NULL);
   CREATE INDEX "session_userId_idx" ON "session" ("userId");
   CREATE INDEX "account_userId_idx" ON "account" ("userId");
   CREATE INDEX "verification_identifier_idx" ON "verification" ("identifier");`,
  // Issue #92: a workspace per user. Every board has an owner, nested boards their top-level board's; deleting an
  // account deletes its boards. Existing boards go to the first admin, with the saved revision, or wait unowned for
  // npm run db:admin. A new database keeps no boards: the dummy board is only the dev user's. Each user has a save
  // revision, 0 until their first save.
  `ALTER TABLE boards ADD COLUMN owner_id TEXT REFERENCES "user" ("id") ON DELETE CASCADE;
   DELETE FROM boards WHERE NOT EXISTS (SELECT 1 FROM board_state);
   UPDATE boards SET owner_id = (SELECT id FROM "user" WHERE role = 'admin' ORDER BY "createdAt", rowid LIMIT 1);
   CREATE INDEX boards_owner ON boards(owner_id);
   CREATE TABLE workspaces (user_id TEXT PRIMARY KEY NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE, revision INTEGER NOT NULL CHECK (revision >= 0));
   INSERT INTO workspaces (user_id, revision) SELECT owner_id, (SELECT revision FROM board_state) FROM boards WHERE owner_id IS NOT NULL LIMIT 1;
   DROP TABLE board_state;`,
  // Issue #94: guests. Better Auth's anonymous plugin marks a guest account; guests without a live session (30 days
  // without a visit) are deleted with their boards.
  `ALTER TABLE "user" ADD COLUMN "isAnonymous" integer;`,
  // Issue #96: assistant requests per user on their latest UTC day of use, for the daily limit.
  `CREATE TABLE assistant_usage (user_id TEXT PRIMARY KEY NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE, day TEXT NOT NULL, requests INTEGER NOT NULL CHECK (requests > 0));`,
];

export function openDatabase(path = process.env.DATABASE_PATH || "./data/kanban.sqlite", migrate = false) {
  if (path !== ":memory:") mkdirSync(dirname(resolve(/* turbopackIgnore: true */ path)), { recursive: true });
  const db = new Database(path);
  try {
    db.pragma("foreign_keys = ON");
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = FULL");
    db.pragma("busy_timeout = 5000");
    if (migrate) {
      db.transaction(() => {
        const version = db.pragma("user_version", { simple: true }) as number;
        if (version > migrations.length) throw new Error("Database schema is newer than this application.");
        for (let index = version; index < migrations.length; index++) {
          db.exec(migrations[index]);
          db.pragma(`user_version = ${index + 1}`);
        }
      }).immediate();
    }
    if (db.pragma("user_version", { simple: true }) !== migrations.length) {
      throw new Error("Database is not initialized. Run npm run db:migrate before starting the server.");
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
