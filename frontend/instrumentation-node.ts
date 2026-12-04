import { devAutoSignIn } from "./app/server/dev-sign-in";

// A production server refuses dev auto sign-in. Next.js only logs errors thrown from register()
// and keeps serving, so stop the process.
try { devAutoSignIn(); }
catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
