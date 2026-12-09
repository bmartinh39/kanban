# Kanban Project

## Business Requirements

- An MVP of a Kanban style Project Management application as a web app  
- The web app should only have 1 board
- The board has fixed 5 columns that can be renamed  
- Each card has a title and details only
- Drag and drop interface to move cards between columns
- Add a new card to a column; delete an existing card
- No more functionality: no archive, no search/filter. Keep it simple.
- The priority is a slick, professional, gorgeous UI/UX with very simple features
- The app should open with dummy data populated for the single board

## Technical Details

- Implemented as a modern NextJS app, client rendered
- The NextJS app should be created in a subdirectory `frontend`
- No persistence
- No user management for the MVP
- Use popular libraries
- As simple as possible but with an elegant UI

## Approved follow-up scope

The requirements above describe the original MVP. These implemented follow-ups extend that baseline:

- Cards can be reordered within a column using pointer or keyboard controls.
- An in-app AI assistant can create cards, edit titles/details, and move cards between existing columns. It can create, rename, and delete lists; every proposed list deletion requires the app's explicit confirmation dialog before the entire revision-checked batch is saved. It cannot delete individual cards.
- The assistant is shown on the right on desktop by default; a collapse button in its header hides it and the top-bar AI Assistant button reopens it, keeping the conversation and draft (issue #30). At 700px and below, the AI Assistant button opens a modal bottom drawer that preserves the conversation and draft across opens. Lists wrap into responsive rows with normal vertical page scrolling when the drawer is closed.
- Issue #5 supersedes the MVP persistence restriction: the shared board is stored in SQLite and survives reloads and server/container restarts. Chat remains in memory and resets on reload. Deployments run a Next.js Node.js server rather than a static export.
- Issue #3 supersedes the fixed-five constraint: users can create named lists through the board UI. Start with the same five dummy-data lists and persist additional lists through the revision-checked API. Every list has a delete icon and always requires confirmation, including empty lists. Confirmed deletion atomically removes its cards too. Use the approved centered desktop dialog and bottom sheet on mobile, with the project palette and fade-in/fade-out animation that respects reduced motion. Empty boards are allowed and never reseeded. The assistant uses the same confirmation design for list deletion.
- Issue #43: card titles and details are edited in place on the card, in borderless fields that inherit the card's background. Clicking either starts editing with the caret where clicked; Enter in the title, Ctrl/Cmd+Enter in the details, or leaving the card text saves, and Escape cancels.
- Issue #44: cards have four priority levels plus none: Low (blue) and Medium (amber) at a lighter strength, High (orange) and Urgent (red, with an alert icon) solid. Each level shows its name and icon, never color alone, in a bar along the top of the card that opens the priority menu. The add-card dialog offers the same menu (issue #58). The assistant cannot set priority.
- Issue #50: there is no drag corner. A mouse drags a card from the free space around its text, which stays clickable and selectable; a touch long-press drags from anywhere except the strip's controls.
- Issue #51: the create-list dialog sets a list's dot color with a fixed-lightness hue wheel and ten common swatches. Colors are stored per list (lowercase `#rrggbb`) and cannot be changed after creation. Issue #59: the wheel stays collapsed behind an 11th rainbow "Custom color" swatch that toggles it; a custom color fills that swatch. The assistant cannot choose colors; its new lists take the next default swatch.
- Issue #53: lists are dragged by their header's free space (pointer, 180ms touch long-press, or Space with arrow keys). Each list stores its own lane; a drop inserts it above a list or at the end of the lane under the pointer, and only that lane and the list's old lane change. Lanes beyond the screen's count fold into the visible ones in order (one column on phones). New lists, including the assistant's, go to the bottom of the shortest visible lane. The assistant cannot move lists or see lanes.
- Issue #60: a list name is edited in place like a card title, with no rename button. Clicking, tapping or Enter on the name starts editing; Enter or leaving saves and Escape cancels; a blank or unchanged name keeps the current one. A mouse on the name edits instead of dragging, while a touch long-press anywhere on the header, the name included, still drags the list.
- Issue #71: an icon that names a button's action, such as +, goes before its label; directional or "go" icons, such as Send, go after it.
- Issue #76 (part of #64, backend only): every list belongs to a board and a card can own one board, titled by the card. Boards without an owning card are top-level; the existing board is top-level `main` and stays the API default. `/api/board` and `/api/board/actions` take `?board=<id>` (404 if unknown); card and list commands apply wherever their target is and the response is the named board, whose snapshot has a `path` (with titles) when nested; cards that own a board carry `boardId`. `create-board` gives a card an empty board with a client-chosen id; deleting a card or list deletes its boards recursively; a card move may target a list on another board but never inside the card's own board. One database-wide revision covers all boards.
- Issue #77 (part of #64, design approved in #75): a strip along the bottom of every card shows "+ Board" (always visible, placeholder grey) or "Board" with an arrow (mint) once the card has a board; 24px, 32px at 700px and below, never a drag source. "+ Board" creates the board and opens it. Boards open in place on one page at `/?board=<id>` (the default board is `/`) so the assistant's conversation and draft survive; Back/Forward and reload work. A nested board shows a breadcrumb (a back link at 700px and below) and its title, edited in place like a list name, which edits the owning card's title. An empty board shows "This board is empty" with its own Add list button instead of the toolbar's. A view transition grows the card into the board (reversed going back); reduced motion crossfades. Card and list delete dialogs name the boards that go with them. The assistant plans against the board in view.
- Issue #78 (part of #64): the assistant works on any board. It gets the full board in view plus an outline of every board (paths, list names, card titles; one small query, not the whole workspace, see #80). Operations name a board by title or full path (`board` for the list, `sourceBoard` for the card; null is the board in view) and ambiguous names are asked about, never guessed. It can move cards between boards (never into the card's own board or one inside it) and give a card an empty board (`create-board`). Operations run in order, so one request can create a board, lists on it and cards in those lists. The server returns the outline with each plan so the browser resolves the same targets at that revision; list deletions on other boards are confirmed with the board named.
- Issue #13: a top-bar Boards menu (a dropdown under the button on desktop, a bottom sheet at 700px and below) lists every top-level board, marks the one in view, opens boards in place, creates empty boards by name, and deletes them after confirmation with their lists, cards and nested boards. Top-level boards have stored titles (migration 7) edited in place like a nested board's title. Every board link is `/?board=<id>`; `/` and the API without `?board` use the first top-level board, superseding `main` as the default in #76 and #77. Any board may be deleted, including the last: an empty workspace shows "No boards yet" with a New board button and is never reseeded. Snapshots always carry `path` and the top-level `boards`. The assistant sees every board but cannot create, rename or delete top-level boards.
- Issue #91 (part of #11): accounts and sessions with Better Auth on the app's SQLite database (tables in migration 8): register and sign in with username, email and password; database sessions in an httpOnly, SameSite=Lax cookie, Secure in production, 30 days with remember me; password reset by email through SMTP (`SMTP_URL`, `EMAIL_FROM`), logged instead in development, links single-use for 1 hour, resetting signs out other sessions; roles `user` and `admin` with `requireAdmin` for admin-only routes and `npm run db:admin -- <username>`; attempt limits per client address on sign-in, register and reset. Board and assistant APIs answer 401 without a session. `DEV_AUTO_SIGN_IN=1` makes requests without a session, and the page, the seeded dev user in development; a production server exits with it set. Browser tests sign in through a saved session (`e2e/auth.setup.ts`).
- Issue #92 (part of #11): a workspace per user. Every board has an owner (migration 9); reads, saves and the assistant's outline only cover the signed-in user's boards, and another user's board ids answer 404. Each user has their own save revision, replacing the database-wide one from #76. Ids stay unique across the database; reusing one is rejected. New users start empty and are never seeded; a new database has no boards. Only the dev user gets the dummy "Project board", under new ids. Existing boards and their revision go to the first admin; without one they stay unowned until `npm run db:admin` promotes an account, which then owns them. Deleting an account deletes its boards. Browser tests build the dummy board for their account through the board API.
- Issue #93 (part of #11, design 1A approved in #90): signed out, the page shows a sign-in modal over a blurred board shape (no data loads), a bottom sheet at 700px and below, with Sign in and Create account tabs, "Keep me signed in for 30 days" (checked), forgot password, "Check your email", and the new-password screen a reset link opens (`/?token=`), which names the account and signs in. Signing in shows the board in the URL. Sign-in and reset never say whether an account exists; registering names a taken username or email; too many attempts show the wait and disable Sign in. The top bar's account button (initial and username, the initial alone on phones) opens a menu with the username, email and Sign out. A 401 while working shows "You have been signed out" over the board, keeping its place and the assistant's conversation; signing in again reloads the board and never replays the failed save, and another account reloads the page. On phones the AI Assistant button shows only its icon. "Continue with Google" is #95.
- Issue #94 (part of #11, design approved in #90): "Try the demo without an account" on the sign-in screen starts a guest (Better Auth's anonymous plugin, migration 10) with an empty workspace. Guests see "Guest" and Create account in the top bar (the icon alone on phones), a banner about deletion after 30 days without a visit with "Keep my boards", and an assistant panel (or phone drawer) that invites them to register; the assistant API answers 403 to guests. Registering or signing in from the guest menu, banner or panel moves the guest's boards to that account, after its own, and deletes the guest. Guests without a live session are deleted with their boards at startup and daily; `/api/account` renews the session cookie on a visit, at most daily, so sessions last 30 days from the last visit. Each address may start 5 demos an hour, and at most 1000 guests exist at once. Guest limits on boards and lists come with #96.
- Issue #95 (part of #11): "Continue with Google" through Better Auth, under "or" on the Sign in and Create account tabs (also for guests, whose boards come along), shown only when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set (`/api/account/providers`). Google returns to the same board URL. An email Google has not verified never signs in, links or creates an account; a verified one signs in to the account with that email, linking Google to it, or creates an account with a free username from the email and no password. Linking to an account whose email was never confirmed takes it over: its password and other sessions are removed. A failed return (`?error=`) is explained on the sign-in screen. Tests stub Google's token endpoint; no live Google calls.
- Issue #96 (part of #11): server-side usage limits in `app/limits.ts`, for every save including the assistant's (a batch past a limit is rejected whole, HTTP 403 with the reason). Accounts: 50 boards (nested included), 20 lists per board, 2,000 cards per workspace, boards 5 levels deep counting the top-level board, 50 assistant requests per UTC day (HTTP 429, counted in migration 11). Guests: 5 boards, 10 lists per board, 200 cards, 3 levels, no assistant. Admins are not limited. Only growth past a limit is refused, so a workspace already over one (a guest's boards moved into an account) can still be edited and trimmed. A form or the assistant that asked shows the reason itself; otherwise (drag and drop, "+ Board") the board shows it under the toolbar with no Reload board button and the status stays Saved, plus Create account for guests. Any failed save from a form shows its error only in the form once the board is read back.
- Ask the user to approve material design/interaction choices before implementing them (for example, choosing a mobile bottom sheet instead of a centered popup). Routine fixes within an already approved design can proceed.

## Assistant architecture and configuration

- Keep chat UI and board operations independent of AI vendors. The API route uses `AssistantProvider.generatePlan`; provider protocols belong in `frontend/app/server/assistant/`.
- OpenAI and OpenRouter currently share the Responses API adapter. Add an adapter implementing the interface for a new protocol, and register it in `providers.ts`.
- Select supported providers and models with `AI_PROVIDER` and `AI_MODEL`, followed by a server restart or redeploy. Switching an existing provider/model must not require application code changes.
- The checked-in example pins `AI_PROVIDER=openrouter` and `AI_MODEL=nvidia/nemotron-3.5-super-vl:free`. Keep an explicit model selection for predictable behavior. Verify current endpoint availability and JSON-schema support before choosing another model; a model page alone does not prove an active endpoint exists.
- Store real keys only in the ignored `frontend/.env.local` or hosting secrets. OpenAI uses `OPENAI_API_KEY`; OpenRouter uses `OPENROUTER_API_KEY`. `.env.example` must contain empty key placeholders. Never expose keys through `NEXT_PUBLIC_`, logs, browser responses, or commits.
- `AI_MODEL` takes precedence over defaults. Legacy `OPENAI_MODEL` applies only to OpenAI. Read only the selected provider's key and never silently fall back to another model or provider.
- Treat model output as untrusted: validate its schema and every target before applying the complete batch. Ambiguous/invalid requests must leave the board unchanged. Reject responses if the board snapshot changed while waiting.
- Retain card IDs and content during edits/moves. The database is authoritative. The assistant reads a saved snapshot and proposes actions with its revision; the server validates and commits the entire batch only against that revision. Keep provider errors free of credentials and upstream private details.

## Database and deployment

- Use SQLite with `better-sqlite3`, prepared SQL, numbered migrations, and a save revision per user (issue #92). Keep database access server-only under `frontend/app/server/db/`.
- `DATABASE_PATH` defaults to `./data/kanban.sqlite` locally and `/data/kanban.sqlite` in Docker. Keep the database directory on local persistent storage; mount the entire directory for WAL/SHM files.
- `npm run dev` and `npm start` migrate before serving traffic. Only the dev user is seeded, once, when created (issue #92); never reseed an emptied board or workspace. Builds must not open the deployment database.
- Board mutations and assistant batches share the revision-checked transactional API. HTTP 409 means reload and review; never silently replay or overwrite stale changes. Keep drag previews local and save once on drop.
- Use the backup command for live backups; restore into an empty volume while the app is stopped. Database files, sidecars, backups, and environment secrets must remain untracked.
- Test with isolated temporary databases and controlled AI responses. No database reset endpoint or production test data. Chat persistence and live collaboration remain outside issue #5; list creation is covered by issue #3.
- Ordinary browser tests start a dedicated server on port 3210 (`PLAYWRIGHT_PORT` may override it), never reuse an existing server, and clear live AI keys. Keep their startup database temporary and remove it only after server shutdown. Keep UI and persistence test artifacts separate.

## Issue workflow

When the user assigns a GitHub issue, work it end to end without asking for each step: create a branch from current `origin/main` (`fix/issue-N-...` or `feat/issue-N-...`), implement, run the task loop from `TESTING.md`, commit, push the branch, open a PR that references the issue (`Closes #N`) with a short verification summary, then check CI and fix failures on the same branch. Before opening the PR, update `README.md` usage and the `AGENTS.md` approved scope when the change affects them. Never push to `main`, merge, force-push, or close issues; the user reviews and merges. Still stop and ask for material design or interaction choices, scope beyond the issue, or anything destructive.

Keep each issue's body the current statement of its scope: when a decision changes it, edit the body, not only the comments, so a reader of the body alone gets it right. A parent issue keeps its agreed decisions and its sub-issue checklist in the body, as #64 does; comments hold the discussion.

## Concurrent agent work

By default, a single agent works in the main checkout on its own task branch; no worktree is needed. Multi-agent mode is opt-in: only when the user explicitly starts parallel agents, follow `MULTI_AGENT.md` for worktree ownership and integration. In that mode, each concurrent task must use its own branch and worktree before editing. Never switch, stash, reset, stage, or commit in another agent's checkout. Do not spawn additional agents unless the user or applicable instructions explicitly request delegation.

## Verification strategy

Follow `TESTING.md` (run from `frontend`). Agents run the fast task loop; CI runs the full gate on every pull request. Do not run the full gate locally unless CI is unavailable or a CI failure needs reproducing.

- Use the same contract tests for every provider, including model/key selection, configuration failures, malformed output, refusals, and upstream errors. Automated tests use controlled responses, never paid inference.
- Keep pointer coordinates within the actual visible board frame; scrolling and sorting previews can invalidate earlier measurements.
- For a live provider smoke test, use synthetic board data, the explicitly selected model, and the server route. Report it separately from mocked coverage. A server launched inside a network-restricted sandbox can serve the board while all AI requests fail.
- Start or restart the local app server only when handing off application work that the user needs to try.
- Check `git diff --check` and verify no secret values are staged before committing. Put verification results and known limitations in the pull request description, not `PLAN.md`; keep `README.md` concise.

## Color Scheme

The app has one dark theme. Its colors are CSS variables at the top of `frontend/app/globals.css`, the single source of truth: use those variables instead of new color values.

- Mint accent `--accent` (`#91f4cc`): primary buttons, focus outlines, the brand mark and active states. Brand only; never a priority color.
- Surfaces, from back to front: `--page`, `--board`, `--panel`, `--raised`, with `--hover` and `--line` for hover fills and borders.
- Text: `--text` for content and headings, `--muted` for supporting text and labels.
- Danger: `--danger` for destructive actions such as delete confirmations.
- Card priorities use the `--priority-*` tokens (issue #44); list dot colors are stored per list (issue #51).

## Strategy

This was the original MVP process and is complete. For follow-up work, use `TESTING.md` for verification.

1. Write plan with success criteria for each phase to be checked off. Include project scaffolding, including .gitignore, and rigorous unit testing.
2. Execute the plan ensuring all critiera are met
3. Carry out extensive integration testing with Playwright or similar, fixing defects
4. Only complete when the MVP is finished and tested, with the server running and ready for the user

## Coding standards

1. Use latest versions of libraries and idiomatic approaches as of today
2. Keep it simple - NEVER over-engineer, ALWAYS simplify, NO unnecessary defensive programming. No extra features - focus on simplicity.
3. Be concise. Keep README minimal. IMPORTANT: no emojis ever
