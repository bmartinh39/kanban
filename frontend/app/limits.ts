// Shared input budgets for the UI, board API and assistant route.
export const fieldCharacterLimit = 20_000; // Card titles/details and list names.
export const idCharacterLimit = 100;
export const batchLimit = 20; // Board actions per save and assistant operations per plan.
export const laneLimit = 12; // Stored list lanes; more than any screen shows at the 240px minimum list width.
export const chatMessageCharacterLimit = 4_000;
export const chatHistoryLimit = 20;
export const chatHistoryByteLimit = 64_000; // UTF-8 bytes; keeps assistant requests well under the request budget.
export const requestCharacterLimit = 200_000;
// Byte budget for request bodies, enforced while streaming. One UTF-16 code unit is at most
// 3 UTF-8 bytes, so every request within the character limit also fits this byte limit.
export const requestByteLimit = requestCharacterLimit * 3;
export const nameDisplayLimit = 80; // Card/list names quoted in assistant outcome messages.

export const utf8Bytes = (value: string) => new TextEncoder().encode(value).length;

export function clip(value: string, limit: number) {
  if (value.length <= limit) return value;
  // Never split a surrogate pair, so clipped text stays valid UTF-8.
  const end = /[\uD800-\uDBFF]/.test(value[limit - 2]) ? limit - 2 : limit - 1;
  return `${value.slice(0, end)}…`;
}

// Usage limits (issue #96), checked on the server for every save, the assistant's included. Admins have none.
// A board's depth counts the top-level board as 1, so a depth of 5 is a top-level board and 4 levels inside it.
export type WorkspaceLimits = { boards: number; listsPerBoard: number; cards: number; depth: number };
export const userLimits: WorkspaceLimits = { boards: 50, listsPerBoard: 20, cards: 2_000, depth: 5 };
export const guestLimits: WorkspaceLimits = { boards: 5, listsPerBoard: 10, cards: 200, depth: 3 };
export const assistantDailyLimit = 50; // Requests per user per UTC day; guests cannot use the assistant.
