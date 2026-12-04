"use client";

import { createAuthClient } from "better-auth/client";
import { anonymousClient, usernameClient } from "better-auth/client/plugins";

/** Better Auth's browser client (issue #91): sign in, register, password reset, guests and sign out under /api/auth. */
export const authClient = createAuthClient({ plugins: [usernameClient(), anonymousClient()] });

/** A guest (issue #94) has no username, and a placeholder email that is never shown. */
export type Account = { id: string; username: string | null; email: string; guest: boolean };

/** The signed-in account, or null when signed out (issue #93). Throws when the server cannot be reached. */
export async function fetchAccount(): Promise<Account | null> {
  const response = await fetch("/api/account", { cache: "no-store" });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error("Could not reach Forma.");
  return response.json();
}
