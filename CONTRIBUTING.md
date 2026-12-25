# Contributing

## Ground rules
- Keep the repo generic: no persona/streamer/channel names in `src/`, `admin/`, `streamer-bot/`, or tests. Put personalization in `.env`, JSON config, or SQLite.
- Config and secrets live only in `.env` (gitignored) or JSON; runtime data lives only in `data/` (gitignored).
- C# stays transport-only; all logic lives in the NodeJS backend.

## Conventions
- Node >= 22.13 (`node:sqlite`, no npm dependencies), CommonJS, `'use strict'`, 2-space indent.
- Prepared statements are cached per database handle (`WeakMap`).
- A persistence write transaction must never span an `await`, provider call, or HTTP request.
- Mode priority: reactive > greeting > proactive. Overlay never fires on `mode: "none"`. Cooldowns are claimed **before** any provider await.
- Schema changes go through `MIGRATIONS` in `src/memory/db.js` plus a `db.schemaVersion` bump; de-duplicate rows before adding a UNIQUE index, and keep migrations idempotent.

## How to work
- Run `npm test` before and after your change; add a regression test per fix (backend/context in `test/phase*.test.js`, admin in `test/admin.test.js`, ports/config in `test/config-ports.test.js`).
- Tests must use `os.tmpdir()` DB paths, never `data/`.
- To try the admin locally (never during a live stream): `ADMIN_ENABLED=true ADMIN_TOKEN=<secret> npm run admin`.
- See `STRUCTURE.md` for the canonical layout; see `docs/architecture.md` for data flow.

## PR checklist
- [ ] `npm test` green
- [ ] No new dependencies, no build step, no CDN assets
- [ ] No persona strings (grep `src/` and `admin/` for any old or current character name)
- [ ] Docs updated where behavior changed (README.md, STRUCTURE.md, CHANGELOG.md)
- [ ] Commit message in `area: summary` form

## Licensing
MIT — see `LICENSE`. Contributions are accepted under the same license.
