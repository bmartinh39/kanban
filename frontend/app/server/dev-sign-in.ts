/** Development only (issue #91): requests without a session act as the seeded dev user. Never allowed in production. */
export function devAutoSignIn(env: Record<string, string | undefined> = process.env) {
  if (env.DEV_AUTO_SIGN_IN !== "1") return false;
  if (env.NODE_ENV === "production") throw new Error("DEV_AUTO_SIGN_IN must not be set in production.");
  return true;
}

export const devUser = { name: "dev", username: "dev", email: "dev@example.com", password: "dev-password" };
