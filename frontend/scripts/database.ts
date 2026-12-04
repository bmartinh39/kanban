import nextEnv from "@next/env";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { openDatabase } from "../app/server/db/connection.ts";

nextEnv.loadEnvConfig(process.cwd());
const command = process.argv[2];
const db = openDatabase(undefined, command === "migrate");
try {
  if (command === "backup") {
    const destination = process.argv[3];
    if (!destination) throw new Error("Usage: npm run db:backup -- <destination.sqlite>");
    if (resolve(destination) === resolve(process.env.DATABASE_PATH || "./data/kanban.sqlite")) throw new Error("Backup destination must differ from the active database.");
    mkdirSync(dirname(resolve(destination)), { recursive: true });
    await db.backup(destination);
    console.log("Database backup completed.");
  } else if (command === "admin") {
    // Issue #91: makes a registered account an administrator, for example the first one. Boards from before
    // accounts that had no admin to go to become theirs (issue #92).
    const username = process.argv[3]?.trim().toLowerCase();
    if (!username) throw new Error("Usage: npm run db:admin -- <username>");
    const claimed = db.transaction(() => {
      const user = db.prepare(`UPDATE "user" SET role = 'admin' WHERE username = ? RETURNING id`).get(username) as { id: string } | undefined;
      if (!user) throw new Error(`No account has the username ${username}.`);
      return db.prepare("UPDATE boards SET owner_id = ? WHERE owner_id IS NULL").run(user.id).changes;
    }).immediate();
    console.log(`${username} is now an administrator.${claimed ? " The boards from before accounts are now theirs." : ""}`);
  } else if (command !== "migrate") throw new Error("Expected migrate, backup or admin.");
} finally { db.close(); }
