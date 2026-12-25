# Project Nyx

Generic virtual-character brain: a lightweight NodeJS backend that sits behind Streamer.bot and owns context, memory, and decisions, plus a thin C# HTTP transport for Streamer.bot.

All identity and lore live in `.env`, JSON config, and SQLite — never in source code.

## Current status: Phase 6 (Admin tooling)

Implemented:
- NodeJS HTTP server (`GET /health`, `POST /events`) with no runtime npm dependencies (uses built-in `node:sqlite`, Node >= 22.13, recommended Node 24 LTS).
- Config loading and validation (`.env` + `src/config/default.json`).
- SQLite schema (v4) for automatic and editable data worlds, idempotent event writes, v1→v2, v2→v3, and v3→v4 migrations, and retryable reply states (`none`/`pending`/`replied`/`failed`) on both `chat_history` and `snapshots`.
- Reactive mode: name-triggered replies via Groq with Tier-1 core lore + keyword-selected Tier-2 knowledge, user-status shielding, curated per-user overrides, clean text shaping (200-char limit, no emoji), and a cooldown claimed before the provider call.
- Layer 3 context snapshot: recent chat (including messages that never mention the persona) plus gacha/patpat/donation activity grounded into the prompt and Tier-2 keyword selection, bounded by time window and row limits, with the speaker's own pinned cause and previous replies.
- Greeting mode (opt-in): procedural templates for new viewers (no LLM call) and narrative quality-provider greetings for loyal users; reactive name triggers take priority, and each user is greeted at most once per run.
- Proactive mode (opt-in): activity-driven (snapshot, never a blind timer) via the cheap domestic provider, with idle threshold, activity volume gates, escalating cooldown, and no double-posting after reactive/greeting replies.
- Expression overlay (opt-in): procedural rule-based expression commands from the editable `expressions` table plus a typing toggle around provider calls; no LLM, no overlay on silent events.
- Thin C# transport for Streamer.bot (`streamer-bot/`); C# timeout (10s default) must stay above `REACTIVE_TIMEOUT_MS` (4s default).
- Setup/seed/backup scripts and tests.

Optional on-demand LAN admin (`admin/`) is available as a separate process; it is never started by `npm start` and must never be enabled during a live stream.

## Quick start

```sh
npm test
cp .env.example .env        # PowerShell: Copy-Item .env.example .env
# set TRIGGER_NAMES, GROQ_API_KEY, GROQ_MODEL, DB_PATH, BACKEND_TOKEN
npm run seed                # initialize DB + generic rule templates
npm start                   # or: npm run dev
```

Persona identity is never hardcoded. Trigger names come from `TRIGGER_NAMES` or the editable `rules.trigger_names` row; Tier-1/Tier-2 lore and `responses_unique` live in SQLite (populate via the on-demand admin or SQL). Without Groq credentials, triggered events return 503 `provider_unavailable`.

Reactive settings: `REACTIVE_TIMEOUT_MS=4000` (must stay below the C# transport timeout), `REACTIVE_MAX_TOKENS=90` (sized for the 200-char chat limit), `REACTIVE_COOLDOWN_MS=5000`. Snapshot settings are JSON-only in `src/config/default.json`: `windowMs: 120000`, `maxChatMessages: 30`, `maxEvents: 6`, `maxMessageChars: 120`, `maxPayloadChars: 200`, `pinnedUserMessages: 3`, `pinnedUserEvents: 2`, `selfLabel: "bot"`.

Why these bounds: 30 x 120 chars keeps the prompt roughly size-neutral versus the old 12 x 160 while surviving ~30 messages of chat noise; pinned rows (for the speaking user, ignoring the time window) guarantee the user's own cause survives any amount of noise. The persona's previous replies are read from `chat_history.reply_text` and emitted with the configurable `snapshot.selfLabel` (default generic `bot`), so no extra writes or schema changes are needed.

Greeting settings are JSON-only in `src/config/default.json` (`greeting.enabled` defaults to `false` so untriggered chat stays quiet until greeting rules are configured; set `GREETING_ENABLED=true` or `greeting.enabled: true`). `newViewerTemplates` use `{username}` and are procedural; `loyalStatuses` selects which `users.status` values receive a Groq-generated greeting. Templates/statuses/prompt can be overridden by an editable `rules.greeting_templates` row (`config_json`).

Proactive settings are JSON-only in `src/config/default.json` (`proactive.enabled` defaults to `false`; set `PROACTIVE_ENABLED=true`). It is evaluated only when an inbound event arrives and requires `minActivityEvents` or `minChatMessages` in the snapshot with earlier windowed activity within `idleThresholdMs` (overridable via the editable `rules.idle_threshold_ms` row), plus an escalating cooldown (`cooldownMs` doubling up to `maxCooldownMs`, reset after a quiet gap); replies use `DOMESTIC_API_KEY` / `DOMESTIC_BASE_URL` / `DOMESTIC_MODEL` with `timeoutMs: 4000` (below the C# transport timeout).

Overlay settings are JSON-only in `src/config/default.json` (`overlay.enabled` defaults to `false`; set `OVERLAY_ENABLED=true`). Expression rules live in the editable `expressions` table (`trigger_condition` supports `always`, `mode:<mode>`, `source:<source>`, `type:<eventType>`, `keyword:<text>`, or plain keywords, comma-separated AND; most specific wins). For provider replies, `overlay` emits `typing` on/off commands around the expression; procedural replies emit only the expression. Streamer.bot routes the `overlay` array via `nyx.overlayJson`. `GET /health` reports `config.phase` (6) and `db.schemaVersion` (4).

Verify:

```sh
curl http://127.0.0.1:<PORT>/health
curl -X POST http://127.0.0.1:<PORT>/events \
  -H "Content-Type: application/json" \
  -d '{"type":"chat","user":{"id":"u1","name":"viewer"},"message":"hello"}'
```

Replace `<PORT>` with the backend `PORT` from `.env` (default `PORT=8787`). If `BACKEND_TOKEN` is set, add `-H "X-Backend-Token: <token>"` to POST requests. If you change `PORT` or `ADMIN_PORT`, restart the processes and update the C# transport URL to match.

Example lore (fictional placeholder "Astra", not shipped as data):

```sh
npm run seed
sqlite3 data/nyx.db < docs/lore-example.sql      # or: paste rows via npm run admin
```

The admin route (`npm run admin`) is recommended for non-technical users. See `docs/lore-example.sql` for the editable rows, `docs/csharp-example.md` for a complete Streamer.bot C# action, and `docs/setup.md` for detailed setup notes.

## HTTP event contract

`POST /events` accepts:

| Field | Type | Notes |
|-------|------|-------|
| `type` | string | One of `config.eventTypes` (`chat`, `gacha`, `patpat`, `donation`) |
| `eventId` | string | Optional; generated if omitted |
| `user` | object or string | `{ id, name }` or a plain user identifier |
| `message` | string | Required for `type: "chat"` |
| `channel`, `source` | string | Optional metadata |
| `timestamp` | number | Optional epoch ms (seconds are auto-converted) |
| `meta`, `payload` | object | Optional event-specific data |

Response: `{ ok, eventId, duplicate, mode, reply, overlay, meta }` (`duplicate` is `true` on a retried `eventId`; reactive replies set `mode: "reactive"` with clean `reply` text). Errors: `{ ok: false, error: { code, message } }` (400/401/404/413, 429 `provider_rate_limited`, 502 `provider_error`, or 503 `database_busy` / `provider_unavailable`).

## Admin (Phase 6, on demand)

The admin is a **separate process** and is **never enabled during a live stream** (it edits the SQLite DB directly). Start it only from the main PC when the stream is offline:

```sh
ADMIN_ENABLED=true ADMIN_TOKEN=<strong-secret> npm run admin
# optional: ADMIN_HOST=0.0.0.0 ADMIN_PORT=<ADMIN_PORT> for deliberate LAN exposure (default ADMIN_PORT=8790)
```

`ADMIN_ENABLED=true` without `ADMIN_TOKEN` fails config validation. The listener binds `ADMIN_HOST` (`127.0.0.1` by default) on `ADMIN_PORT` (default `8790`, must differ from `PORT` when admin is enabled); exposing it on the LAN is an explicit opt-in. Every `/api/*` request requires `X-Admin-Token: <ADMIN_TOKEN>` (constant-time comparison over hashes); the static shell contains no data and prompts for the token in-browser (stored in `sessionStorage`). Opening the admin runs schema migrations, so if you bump `db.schemaVersion`, start the admin first (with the stream offline) or the backend afterwards - never in parallel during a stream.

Endpoints: `GET /api/status` (counts, db path, schemaVersion, phase, `writable: true`); read-only `GET /api/users`, `/api/chat?user=`, `/api/events?type=`, `/api/memory`; full CRUD (`POST`/`PUT`/`DELETE`) on `/api/lore-core`, `/api/lore-knowledge`, `/api/responses`, `/api/rules`, `/api/expressions`. Limits: `limit <= 200` (clamped), request body `<= 256 KB` (413), no bulk delete.

## Prerequisites

- **Node.js >= 22.13** (recommended 24 LTS): required because `node:sqlite` is used with no fallback. Node 22.5–22.12 needs `--experimental-sqlite`; avoid those versions. Check with `node --version`.
- **No `npm install`**: zero runtime dependencies. This keeps idle memory low and startup fast on the target hardware (Intel Atom 2009, 2 GB RAM). See `docs/setup.md` for detailed environment notes.
- **SQLite**: provided by Node itself; no DB server to install. The file at `DB_PATH` (`data/nyx.db` by default) is created automatically on first start.
- **LLM provider**: quality (Groq-compatible OpenAI chat completions) for reactive replies and loyal-user greetings, plus a cheap OpenAI-compatible endpoint for proactive. Reactive mode requires `GROQ_API_KEY` and `GROQ_MODEL`; without them a triggered event returns `503 provider_unavailable`. Everything else (persistence, snapshot, procedural greetings, overlay, admin) works without provider credentials. `DOMESTIC_*` is only needed when `PROACTIVE_ENABLED=true`.
- **Streamer.bot** (only for a live stream): a version supporting C# code actions and `Newtonsoft.Json` (shipped with Streamer.bot). Paste `streamer-bot/NyxChatAction.Combined.cs` into one `Execute C# Code` sub-action; the C# transport is not covered by `npm test` and must be verified inside Streamer.bot. See `docs/csharp-example.md`.
- **OS**: Windows and Linux both work; `scripts/backup-db.sh` is POSIX sh (use Git Bash or WSL on Windows). No Docker, no build step.
- **Disk/permissions**: the process needs write access to the directory holding `DB_PATH` (for the SQLite file and its `-wal`/`-shm` files).

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| `503 provider_unavailable` | Missing `GROQ_API_KEY`/`GROQ_MODEL` (or `DOMESTIC_*` for proactive) | Set the credentials in `.env`, restart the backend |
| `502 provider_error` | Provider rejected the request (wrong model id, revoked key, or upstream error) | Read the new `body` field in the backend log, list models with `GET /openai/v1/models`, then fix `GROQ_MODEL`/`GROQ_API_KEY` |
| C# logs `Nyx reply: ...` but nothing appears in chat | The C# action only sets `%nyx.replyText%`; it does not send chat itself | Add a `YouTube Send Message` (or `Twitch Send Message`) sub-action after the C# with `%nyx.replyText%`, guarded by a non-empty check. Inspect `Action History → Inspect Variables After Run` to confirm the variable exists |
| `429 provider_rate_limited` | Provider quota exceeded | Wait or raise quota; the event is still persisted and retrying the same `eventId` is safe |
| `503 database_busy` | Another writer holds the DB (admin running during a stream, or a second backend on the same `DB_PATH`) | Stop the admin / duplicate backend, then retry the same `eventId` |
| Reply always null / `mode: "none"` | Empty `TRIGGER_NAMES` and empty `rules.trigger_names` (the #1 gotcha); greeting/proactive disabled; or the message never addressed the persona | Set trigger names in `.env` or the `rules` row, enable desired modes, or say the name explicitly |
| `duplicate: true` + no reply | Already-answered `eventId` (correct behavior) | Ensure Streamer.bot sends a stable message id (YouTube message id), not a random UUID; see `docs/csharp-example.md` |
| Greeting never appears for a returning viewer | Only `message_count === 1` counts as new; loyal greeting requires `users.status` in `greeting.loyalStatuses` | No code writes `users.status`; set it via admin or SQL |
| Only one new-viewer greeting during a burst | `greeting.cooldownMs` (30000 ms) is global by design | Lower or disable greeting cooldown in `src/config/default.json` |
| Proactive stays silent | Opt-in (`PROACTIVE_ENABLED`), needs snapshot activity AND earlier windowed activity within `idleThresholdMs`, plus the escalating cooldown | Enable it, seed activity events, and check `meta.skipped` (`idle`, `proactive_cooldown`) |
| `overlay` array is empty | `OVERLAY_ENABLED=false`, no matching `expressions` row, or decision was `mode: "none"` (overlay never fires on silent events) | Enable overlay, add a matching expression rule, and check `expressions.enabled` |
| Typing flashes / does nothing | Typing commands inside the payload arrive after the LLM finishes and are a hint only | Toggle typing in Streamer.bot BEFORE and AFTER the HTTP call; set `overlay.typingToggle: false` |
| Admin returns `401` | Missing or incorrect `X-Admin-Token` | Pass `X-Admin-Token: <ADMIN_TOKEN>` from `.env` |
| Admin refuses to start | `ADMIN_ENABLED=false` or empty `ADMIN_TOKEN` | Set both `ADMIN_ENABLED=true` and a non-empty `ADMIN_TOKEN` |
| `Invalid ADMIN_PORT: must differ from PORT` | Admin and backend configured on the same port with admin enabled | Give `ADMIN_PORT` a distinct value (default 8790 vs backend 8787) |
| `Database schema version N is newer than supported M` | Older checkout opened a newer database | Use the matching code version or restore a backup |
| Emoji / non-ASCII garbled in chat | Nothing in the backend emits emoji | Check Streamer.bot and the C# action encoding |
| Windows: `sh scripts/backup-db.sh` fails | POSIX sh unavailable in plain CMD/PowerShell | Run it from Git Bash or WSL |

## Known limitations

- Tier-2 lore selection is keyword/substring only; there is no embedding/RAG retrieval yet.
- No data retention: `chat_history` and `snapshots` grow without pruning (plan a manual prune or a future maintenance job).
- Nothing writes `users.status`; loyal/donor/mod labels are manual (admin or SQL).
- Single channel, single persona per process; no multi-tenant routing.
- Proactive is event-driven only (no internal timer); a truly silent chat gets no comment. Its cooldown escalates up to `maxCooldownMs`.
- Greeting cooldown is global, so newcomers arriving in a burst may not be greeted.
- Overlay emits logical commands only (`typing`, `expression`); mapping to OBS/VTube Studio sub-actions is the streamer's job and the mapping is static in Streamer.bot.
- The backend answers only after the LLM finishes: no streaming/partial responses and no push channel (no WebSocket/SSE); clients are request/response only.
- Admin is on-demand, single-user, offline-only; it edits the same SQLite file as the backend and runs schema migrations when it opens the DB.
- `memory_auto` exists in the schema but nothing writes or reads it yet.
- The C# transport is not covered by automated tests.
- Provider prompts use plain text with untrusted-data framing; there is no content filtering or moderation layer.

Contributing: `CONTRIBUTING.md` · Change history: `CHANGELOG.md`.

## Renaming

If a local `.env` or an existing database file from before the rename is present, update `DB_PATH` in `.env` or rename that file to `data/nyx.db` so existing data is preserved.

| Rename point | Where | Notes |
|--------------|-------|-------|
| Persona name | `TRIGGER_NAMES` or `rules.trigger_names` | Controls which name triggers reactive replies |
| Database file | `DB_PATH` | Rename the file and update `.env` to keep data |
| Streamer.bot custom properties | `replyKey` / `overlayKey` args of `NyxAction.ExecuteAsync` | Defaults `nyx.replyText` / `nyx.overlayJson` |
| C# class name | `NyxAction` | Cosmetic only |

No persona name exists in `src/` logic.
