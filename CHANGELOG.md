# Changelog

All notable changes to this project are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- Streamer.bot transport now sends viewer identity as nested `user: { id, name }`, so chat events no longer fall back to `anonymous`.
- C# response parsing no longer exposes `JObject`/`JToken`, avoiding the `IDynamicMetaObjectProvider` / `System.Core` compile error in some Streamer.bot versions.
- Added `streamer-bot/NyxChatAction.Combined.cs`, a one-paste bundle containing the transport, helper, and `CPHInline` entry point.
- Added `streamer-bot/NyxChatAction.cs` (`CPHInline` entry point) and switched the C# transport to `Newtonsoft.Json` (shipped with Streamer.bot).
- Overlay argument names now match the documented contract (`nyx.expression0Name`, not `nyx.expression0.Name`).
- Backend failures/timeouts clear all published C# output arguments, preventing stale replies from being sent on a later run.
- Empty `GROQ_BASE_URL=` no longer erases the built-in Groq endpoint.
- Legacy top-level `userId`/`userName` payloads are accepted for backward compatibility.
- Node engine minimum raised to 22.13 because `node:sqlite` needs `--experimental-sqlite` on 22.5–22.12.

## [0.6.0] - 2026-12-24

### Added
- On-demand LAN admin (`admin/`, `npm run admin`) with `X-Admin-Token` auth, static UI, status/read-only views, and whitelisted CRUD for `lore_core`, `lore_knowledge`, `responses_unique`, `rules`, `expressions`.
- Per-field length caps (`MAX_LENGTHS`) on editable fields and comma-separated keyword input alongside JSON array forms.
- Validation that `ADMIN_PORT` differs from `PORT` when admin is enabled.

### Changed
- `.env.example` ports block and port documentation across README, `docs/setup.md`, and `streamer-bot/README.md`.
- `config.phase` set to `6`.

### Fixed
- SQLite UNIQUE/NOT NULL/FOREIGN KEY/CHECK failures now map to 409/400 structured errors instead of 500.
- `PUT` with an empty body rejected with `400 empty_update`.

## [0.5.0] - 2026-12-24

### Added
- Phase 5 procedural expression overlay (`src/expression/overlay.js`): rule-based commands from the `expressions` table plus typing toggle around provider replies.
- C# named overlay arguments (`{prefix}.mode`, `.duplicate`, `.typing`, `.expressionCount`, `.expression{i}Name/Style/Target/DurationMs`) with stale-slot clearing.

### Changed
- `config.phase` set to `5`; README/STRUCTURE/docs synced, `docs/architecture.md` and `docs/setup.md` created.

## [0.4.0] - 2026-12-24

### Added
- Phase 4 proactive mode (`src/core/proactive.js`, `src/providers/domestic.js`): activity-driven replies via the cheap provider, idle threshold and escalating cooldown, opt-in via `PROACTIVE_ENABLED`.

### Fixed
- Non-chat reply states stored on `snapshots` (schema v4), making proactive replies idempotent and retryable.
- Greeting skips no longer block proactive evaluation; skip reasons are merged in `meta`.
- Idle gate now uses earlier windowed activity only (never the live event timestamp or pinned rows); escalating cooldown prevents continuous chatter.
- `/health` reports `config.phase` instead of a hardcoded value.

## [0.3.0] - 2026-12-23

### Added
- Phase 3 greetings (`src/core/greeting.js`): procedural new-viewer templates and quality-provider loyal-user greetings, reactive priority preserved, editable `rules.greeting_templates` override.

## [0.2.0] - 2026-12-23

### Added
- Phase 2 context snapshot (`src/context/snapshot.js`): windowed chat and activity events, pinned rows for the speaking user, own previous replies from `chat_history.reply_text`, and `lastWindowedActivityAt`.
- Tier-2 lore selection now scans the incoming message plus snapshot text.

## [0.1.0] - 2026-12-23

### Added
- Phase 1 reactive mode (`src/core/conversation.js`, `src/context/lore.js`, `src/context/user.js`, `src/expression/text.js`, `src/providers/groq.js`): name triggers, two-tier keyword lore, user-status shielding, curated overrides, clean 200-char text.

### Changed
- Renamed leftover persona references to `nyx` defaults; DB path `data/nyx.db`.

### Fixed
- Cooldown claimed before provider await; duplicate `eventId` writes idempotent via `ON CONFLICT(event_id) DO NOTHING`; prepared statements cached per DB handle; `SQLITE_BUSY` mapped to 503 `database_busy`; schema v3 reply-state columns on `chat_history`.

## [0.0.1] - 2026-12-23

### Added
- Phase 0 skeleton: NodeJS HTTP server (`/health`, `/events`), config loading/validation, SQLite schema with `PRAGMA user_version` migrations, thin C# Streamer.bot transport, seed/dev/backup scripts, and smoke tests.
