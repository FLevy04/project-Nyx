# Setup

## Target environment

Node >= 22.13 (recommended 24 LTS; Node 22.5–22.12 needs `--experimental-sqlite`), built-in `node:sqlite`, **zero runtime npm dependencies**. Designed for Intel Atom (2009), 2 GB RAM, Debian 13 headless; runs only during streams.

## Backend

```sh
cp .env.example .env        # set TRIGGER_NAMES, GROQ_API_KEY, GROQ_MODEL, DB_PATH, BACKEND_TOKEN
npm run seed                # initialize data/nyx.db + generic rule templates
npm test
npm start                   # or npm run dev
```

Check `GET http://127.0.0.1:<PORT>/health` (default `PORT=8787`) for `phase`, `schemaVersion`, `modes`, and `eventTypes`. Set `GREETING_ENABLED=true`, `PROACTIVE_ENABLED=true`, and/or `OVERLAY_ENABLED=true` only when ready. Populate `lore_core`, `lore_knowledge`, `responses_unique`, `rules`, and `expressions` via the on-demand admin or SQL (no persona data is baked into source); `docs/lore-example.sql` shows a fictional placeholder example, and `docs/csharp-example.md` shows a complete Streamer.bot C# action.

| Variable | Purpose | Default |
|----------|---------|---------|
| `PORT` | backend HTTP (Streamer.bot -> backend) | 8787 |
| `ADMIN_PORT` | on-demand admin UI | 8790 |

To move the backend to 4060 and the admin to 4061, set `PORT=4060` and `ADMIN_PORT=4061` in `.env`. If you change `PORT` or `ADMIN_PORT`, restart the processes and update the C# transport URL to match.

## Provider & timeout rules

- Groq (`GROQ_API_KEY`, `GROQ_MODEL`, optional `GROQ_BASE_URL`) handles reactive and loyal-user greetings; `REACTIVE_TIMEOUT_MS=4000`. Reactive mode needs **only** `GROQ_API_KEY` and `GROQ_MODEL`; without them a triggered event returns `503 provider_unavailable`.
- Domestic (`DOMESTIC_API_KEY`, `DOMESTIC_BASE_URL`, `DOMESTIC_MODEL`) handles proactive replies; `proactive.timeoutMs=4000` in `src/config/default.json`. Not needed unless `PROACTIVE_ENABLED=true`.
- C# transport timeout defaults to 10 s and must stay greater than the backend provider timeout.

## Streamer.bot

Paste `streamer-bot/HttpSender.cs`, `streamer-bot/NyxAction.cs`, and `streamer-bot/NyxChatAction.cs` into **one** `Execute C# Code` sub-action, then wire outputs as described in `streamer-bot/README.md`. The chat/overlay sends are separate sub-actions after the C# block, not additional C# blocks. C# is transport-only; verify it inside Streamer.bot (it is not covered by `npm test`).

## Admin (on demand only)

```sh
ADMIN_ENABLED=true ADMIN_TOKEN=<strong-secret> npm run admin
```

Bind to `127.0.0.1` by default; set `ADMIN_HOST` deliberately for LAN access from the main PC. **Never run the admin while the stream is live.** See README.md for details.

## Backup

`sh scripts/backup-db.sh` copies the SQLite file into `data/backups/` (run while the backend is stopped or idle).
