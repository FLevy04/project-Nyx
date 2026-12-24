# Project Nyx

Generic virtual-character brain: a lightweight NodeJS backend that sits behind Streamer.bot and owns context, memory, and decisions, plus a thin C# HTTP transport for Streamer.bot.

All identity and lore live in `.env`, JSON config, and SQLite — never in source code.

## Current status: Phase 6 (Admin tooling)

Implemented:
- NodeJS HTTP server (`GET /health`, `POST /events`) with no runtime npm dependencies (uses built-in `node:sqlite`, Node >= 22.5, recommended Node 24 LTS).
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
cp .env.example .env        # set TRIGGER_NAMES, GROQ_API_KEY, GROQ_MODEL, DB_PATH, BACKEND_TOKEN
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

## Renaming

If a local `.env` or an existing database file from before the rename is present, update `DB_PATH` in `.env` or rename that file to `data/nyx.db` so existing data is preserved.

| Rename point | Where | Notes |
|--------------|-------|-------|
| Persona name | `TRIGGER_NAMES` or `rules.trigger_names` | Controls which name triggers reactive replies |
| Database file | `DB_PATH` | Rename the file and update `.env` to keep data |
| Streamer.bot custom properties | `replyKey` / `overlayKey` args of `NyxAction.ExecuteAsync` | Defaults `nyx.replyText` / `nyx.overlayJson` |
| C# class name | `NyxAction` | Cosmetic only |

No persona name exists in `src/` logic.
