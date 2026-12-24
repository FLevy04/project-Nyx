# Architecture

## Topology

```
YouTube -> Streamer.bot (MainHub, thin C# transport) -> NodeJS backend -> Streamer.bot -> YouTube / OBS / VTube Studio
```

`src/index.js` serves `GET /health` and `POST /events`. Every inbound event is persisted first in a short `BEGIN IMMEDIATE` transaction, then the decision layer runs. **No DB write transaction ever spans an await, provider call, or HTTP request.**

## Decision order (`src/core/brain.js`)

1. **Reactive** (`src/core/conversation.js`) — configured name trigger matched in chat; Groq quality provider; Tier-1 core lore always active + keyword-selected Tier-2 knowledge; user-status shielding and curated `responses_unique` overrides.
2. **Greeting** (`src/core/greeting.js`) — new viewer procedural templates (no LLM) or loyal user narrative greeting via Groq; opt-in (`greeting.enabled`).
3. **Proactive** (`src/core/proactive.js`) — activity snapshot via the cheap domestic provider, never a blind timer; idle gate and escalating cooldown; opt-in (`proactive.enabled`).
4. **Overlay** (`src/expression/overlay.js`, applied in `src/routes/events.js`) — procedural rule-based `typing` and `expression` commands from the `expressions` table, appended to the response `overlay` array; opt-in (`overlay.enabled`).

## Context layers (`src/context/`)

- `lore.js` — Tier-1 core identity + Tier-2 knowledge selected by keyword/intent from the message and snapshot.
- `user.js` — user status (internally shielded), message count, curated unique responses, cached trigger names.
- `snapshot.js` — windowed chat + activity events plus pinned rows for the speaking user; includes the persona's own previous replies from `chat_history.reply_text` and `snapshots.reply_text`, and reports `lastWindowedActivityAt` for the idle gate.

## Reply-state state machine (SQLite v3/v4)

`chat_history` (v3) and `snapshots` (v4) each carry `reply_state` (`none` / `pending` / `replied` / `failed`) and `reply_text`. On a duplicate `eventId`: `replied` short-circuits with `meta.skipped: 'already_replied'`; `failed`/`pending` retries without inserting a new row; `none` re-evaluates normally. The cooldown slot is claimed before any provider await and stays consumed on failure; retries of failed events bypass the cooldown.

## Migrations

`PRAGMA user_version` is the version marker; a DB newer than `config.db.schemaVersion` is refused. v2 enforces `event_id` uniqueness (dedup keeping lowest id), v3 adds chat reply columns, v4 adds snapshot reply columns. All migrations are transactional and idempotent.
