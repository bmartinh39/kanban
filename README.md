# Forma Kanban

A Next.js Kanban app with accounts, several top-level boards per user, nested boards, list/card creation and deletion, pointer/keyboard sorting, and an AI assistant. Lists wrap into rows with vertical page scrolling. Boards persist in SQLite; chat resets on reload.

Requires Node.js 24.11+ and npm.

```powershell
cd frontend
npm ci
npm run dev
```

Open http://localhost:3000 and sign in or create an account; a board link opened while signed out opens after signing in. The account button at the right of the top bar shows the account and signs out. "Forgot password?" emails a reset link. "Try the demo without an account" starts a guest workspace without the assistant; registering or signing in keeps its boards, and guests are deleted after 30 days without a visit (checked at startup and daily). Each address can start 5 demos an hour, with at most 1000 guests at once. For local testing, set `DEV_AUTO_SIGN_IN=1` in `frontend/.env.local` instead: requests without a session then act as the dev user (username `dev`, password `dev-password`), created on first use with a dummy "Project board". A production server refuses to start with it. Changes save automatically. Conflicting saves reload the latest board for review; other tabs refresh on reload.

- Cards: add one with a title, optional details, and an optional priority (Low, Medium, High, Urgent). Click the title or details to edit in place; Enter in the title, Ctrl/Cmd+Enter in the details, or clicking away saves, and Escape cancels. The bar along the top sets priority; its right corner deletes the card after confirmation.
- Moving cards: drag from the free space around a card's text, or press and hold anywhere on it on touch screens. With a card focused, Space picks it up or drops it, Left/Right change columns, Up/Down choose a position, and Escape cancels.
- Lists: Add list creates one with a name and a color from ten swatches, or the rainbow swatch for a custom color on a wheel. Click a list's name to rename it. The delete icon asks for confirmation before deleting the list and its cards.
- Moving lists: drag a list by the free space in its header, or long-press the header on touch screens. With the header focused, Space and the arrow keys move it.
- Nested boards: "+ Board" along the bottom of a card gives it its own empty board and opens it; "Board" with the arrow opens it later. The board's title is the card's title, editable from either. The breadcrumb (a back link on phones) and the browser's Back button return; each board has its own `/?board=<id>` link. Deleting a card or list deletes the boards inside it, after confirmation.
- Boards: the top bar's Boards menu lists every top-level board, opens one, creates a new empty board, or deletes one with everything inside it after confirmation. A top-level board's title is edited in place. Deleting every board leaves an empty workspace with a New board button; `/` opens the first board.

`npm run dev` and `npm start` run migrations. `DATABASE_PATH` defaults to `./data/kanban.sqlite`. Each account sees and saves only its own boards; a new account starts with an empty workspace, which is never seeded. Boards from before accounts belong to the first administrator; if there is none yet, `npm run db:admin` hands them to the account it promotes. Keep database files out of Git.

Accounts use [Better Auth](https://www.better-auth.com) on the same SQLite database: username, email and password, sessions in an httpOnly cookie (30 days with "remember me"), password reset by email, and roles `user` and `admin`. Make a registered account an administrator with `npm run db:admin -- <username>`. Reset emails go through any SMTP provider set in `SMTP_URL` and `EMAIL_FROM`; without `SMTP_URL`, development writes reset links to the server log. Production needs `BETTER_AUTH_SECRET` (32+ random characters) and `BETTER_AUTH_URL` (the public address); cookies are then Secure, so serve it over HTTPS. Sign-in, register and reset attempts are limited per client address. Workspaces have usage limits, set in `frontend/app/limits.ts`: 50 boards (nested included), 20 lists per board, 2,000 cards and 5 board levels per account, and 5, 10, 200 and 3 for guests; accounts get 50 assistant requests per UTC day. Administrators have no limits. "Continue with Google" appears when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set (a Google Cloud OAuth web client with the redirect URI `<BETTER_AUTH_URL>/api/auth/callback/google`); it signs in to the account with the same email only when Google has verified that email, and otherwise creates an account named after the email. If that account's email was never confirmed, Google takes it over: its password and other sessions are removed ("Forgot password?" sets a new one).

Copy `frontend/.env.example` to `frontend/.env.local` to configure AI. Set `AI_PROVIDER` (`openai` or `openrouter`), `AI_MODEL`, and the selected provider's `OPENAI_API_KEY` or `OPENROUTER_API_KEY`. Restart/redeploy after changes. The example pins `openrouter` / `nvidia/nemotron-3.5-super-vl:free`; no model/provider fallback occurs. Legacy `OPENAI_MODEL` applies only to OpenAI when `AI_MODEL` is unset. Without a key the board still works. Keys stay server-side, never in `NEXT_PUBLIC_`, logs, commits, or images.

AI needs outbound HTTPS from the Node.js server. If it cannot reach the provider, restart the server in an environment with internet access; loading the board alone does not verify AI connectivity.

The assistant works on any board, by title or full path ("Project board > Wedding"); the board in view is the default. It can create, edit, and move cards (also between boards), give a card its own board (but not create, rename or delete top-level boards), and create, rename, or delete lists. List deletion always asks for confirmation, including empty lists; Cancel leaves the whole request unapplied. One request can build a board, its lists and their cards. Providers implement `AssistantProvider.generatePlan`; current OpenAI/OpenRouter protocols live in `app/server/assistant/`. Proposals use the saved board revision and commit atomically. Recent chat and board content go to the selected provider with `store: false`; upstream retention depends on the provider.

For which checks to run, see [TESTING.md](TESTING.md); CI runs the full suite on pull requests. During development, from `frontend`:

```powershell
npm run lint
npm run typecheck
npm test -- tests/board-state.test.ts
npm run test:e2e:chromium -- e2e/board.spec.ts --grep "creates cards"
```

UI suites use controlled APIs and start their own server on port 3210 (`PLAYWRIGHT_PORT` overrides it), with a separate Next.js cache and a temporary database removed after shutdown. An occupied port fails instead of reusing another server; live AI keys are cleared. The persistence suite starts a production server on port 3220 with a temporary real database; build first. Suite artifacts are separate under `test-results/ui` and `test-results/persistence`. Browser coverage includes Chromium, Firefox, and mobile Chromium. Automated tests never call paid inference.

Deploy on a VPS with Docker Compose, from the repository root:

```powershell
docker compose up -d --build
```

The app binds to localhost:3000 for a reverse proxy. Set `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` in the root `.env`; Compose refuses to start without them. Attempt limits identify clients by `X-Forwarded-For`, so the proxy must replace it with the client address, for example `proxy_set_header X-Forwarded-For $remote_addr;` in nginx, not append to it. The app rejects request bodies over 600 KB (HTTP 413); a proxy body limit should be at least that, for example `client_max_body_size 1m;` in nginx. Pass AI settings/secrets through the hosting environment or a local root `.env` file (ignored). One application instance uses the named `kanban-data` volume mounted at `/data`, including SQLite WAL/SHM files. Deleting that volume deletes saved data. Use local disk; consider PostgreSQL when multiple hosts or sustained concurrent writers are needed.

Create a consistent live backup and copy it off the VPS (create the local `backups` folder first):

```powershell
docker compose exec kanban npm run db:backup -- /data/backup.sqlite
docker compose cp kanban:/data/backup.sqlite ./backups/board.sqlite
```

For local development: `npm run db:backup -- ./data/backup.sqlite` from `frontend`. Never copy the active database file alone while it is running.

To restore, stop the application, use a fresh Compose project/empty volume, create its stopped container, copy the backup, then start it. Keep the old project/volume until verification succeeds:

```powershell
docker compose stop kanban
docker compose -p kanban-restore create --build kanban
docker compose -p kanban-restore cp ./backups/board.sqlite kanban:/data/kanban.sqlite
docker compose -p kanban-restore run --rm --no-deps --user root --entrypoint chown kanban node:node /data/kanban.sqlite
docker compose -p kanban-restore up -d
```

Use a new project name if `kanban-restore` already contains data. For non-Docker hosting, run `npm run build` then `npm start` with a writable persistent database directory; static export is unsupported.
