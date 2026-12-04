import { devAutoSignIn } from "./app/server/dev-sign-in";
import { openDatabase } from "./app/server/db/connection";
import { deleteExpiredGuests } from "./app/server/guests";

// A production server refuses dev auto sign-in. Next.js only logs errors thrown from register()
// and keeps serving, so stop the process.
try { devAutoSignIn(); }
catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

// Guests are deleted after 30 days without a visit (issue #94): at startup, then daily, on a connection of its own.
function cleanUpGuests() {
  try {
    const db = openDatabase();
    try { deleteExpiredGuests(db); } finally { db.close(); }
  } catch { console.error("Expired guests could not be deleted."); }
}
cleanUpGuests();
setInterval(cleanUpGuests, 24 * 60 * 60 * 1000).unref();
