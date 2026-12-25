# Project Nyx — Project Structure

This document defines the canonical folder layout. The repo is intentionally **generic and publishable**: no personal/character data is baked into source. All personalization lives in config files (`.env`, JSON) and the SQLite database.

---

## Priority rules for contributors/build agents
- Keep all source **generic**. Never hardcode character names, lore, or streamer-specific strings in code.
- All configuration → `.env` (secrets) or JSON config (structure).
- All runtime data → `data/` (gitignored).
- The C# side stays **thin**: transport only. Logic lives in the NodeJS backend.

---

## Top-level layout

```
project-nyx/
├── README.md                 # project intro + quick start
├── CHANGELOG.md              # version history
├── CONTRIBUTING.md           # contribution ground rules
├── AGENTS.md                 # product spec + build conventions (local, gitignored)
├── STRUCTURE.md              # this file
├── .env.example              # template for env (copy to .env)
├── .gitignore
├── package.json              # NodeJS backend manifest
│
├── src/                      # NodeJS backend — Nyx's "brain"
│   ├── index.js              # entry point: HTTP server, starts brain
│   ├── config/               # config loading (.env, JSON, validation)
│   ├── core/                 # decision orchestration (the 3 modes)
│   ├── context/              # context building (3 layers)
│   ├── providers/            # LLM provider adapters
│   ├── memory/               # SQLite access + memory logic
│   ├── expression/           # procedural expression selection
│   ├── routes/               # inbound HTTP (from Streamer.bot + admin)
│   └── utils/
│
├── streamer-bot/             # C# side (thin transport, for Streamer.bot)
│   ├── NyxChatAction.Combined.cs # one-paste bundle for Execute C# Code
│   ├── NyxChatAction.cs       # CPHInline entry point (chat trigger)
│   ├── NyxAction.cs           # main action executed inside Streamer.bot
│   ├── HttpSender.cs          # HTTP client (forward events, read replies)
│   └── README.md              # install/run instructions in Streamer.bot
│
├── admin/                     # optional on-demand web admin (separate process, LAN)
│   ├── server.js              # plain node:http server, token auth + CRUD
│   └── public/                # static UI (index.html, app.js, style.css)
│
├── data/                      # runtime data (gitignored)
│   ├── nyx.db                 # SQLite file (primary store)
│   └── backups/               # db backup destination
│
├── scripts/                   # dev/maintenance scripts
│   ├── dev.js                 # run backend in development
│   ├── seed.js                # seed default config / lore templates
│   └── backup-db.sh           # snapshot the sqlite db
│
└── docs/
    ├── architecture.md        # data-flow & mode details
    ├── setup.md               # environment + hardware setup notes
    ├── lore-example.sql       # fictional example lore/rules seed
    └── csharp-example.md      # complete Streamer.bot C# action example
```

---

## Directory details

### `src/` — backend core
- **`config/`** — central config loader. Reads `.env` + JSON config; validates at boot. No magic strings in code.
- **`core/`** — the "brain": decides which mode applies and orchestrates the flow.
  - `brain.js` — top-level decision/router.
  - `conversation.js` — reactive mode (name-triggered).
  - `greeting.js` — greeting mode.
  - `proactive.js` — proactive mode (activity/timer aware).
- **`context/`** — builds the 3 context layers before an LLM call.
  - `lore.js` — layer 1 (identity/personality).
  - `user.js` — layer 2 (user status & history).
  - `snapshot.js` — layer 3 (stream activity snapshot: chat, gacha, patpat).
- **`providers/`** — one adapter per LLM provider.
  - `groq.js` — high-quality provider (replies, loyal greetings).
  - `domestic.js` — cheap provider (summaries, proactive).
- **`memory/`** — persistence.
  - `db.js` — SQLite connection + helpers.
  - `automatic.js` — auto memory (user status, chat history).
  - `curated.js` — curated memory (lore, unique per-user responses).
- **`expression/`** — procedural expression selection (no LLM).
  - `text.js` — chat body shaping.
  - `overlay.js` — OBS/VTube Studio expression triggers.
- **`routes/`** — HTTP entry points.
  - `events.js` — event intake from Streamer.bot (chat, gacha, patpat, donation) + procedural overlay attachment.

### Database (SQLite, single `data/nyx.db`)

- Schema version is tracked via `PRAGMA user_version` (currently 4); migrations are idempotent and refuse a newer DB.
- `chat_history` gained `reply_state TEXT NOT NULL DEFAULT 'none'` and `reply_text TEXT` in **v3**.
- `snapshots` gained `reply_state TEXT NOT NULL DEFAULT 'none'` and `reply_text TEXT` in **v4**.
- Both tables enforce `UNIQUE(event_id)` (v2). `reply_state` values: `none`, `pending`, `replied`, `failed`; `reply_text` stores the emitted clean reply so retries are idempotent and previous replies appear in the snapshot.
- Automatic tables: `users`, `chat_history`, `snapshots`, `memory_auto`. Editable tables: `lore_core`, `lore_knowledge`, `responses_unique`, `rules`, `expressions`.

### `streamer-bot/` — C# transport
- Thin C# actions executed **inside Streamer.bot**. Receive chat events, POST to the NodeJS backend, then route the reply (text → YT; animation → OBS/VTube Studio).
- No business logic here.

### `admin/` — optional on-demand web admin
- Separate process (`npm run admin`), never started by `src/index.js` and never enabled during a live stream.
- `server.js` uses `node:http` + `src/config` + `src/memory/db`, token auth (`X-Admin-Token`), whitelisted CRUD, 256 KB body cap, `limit <= 200`.
- `public/` serves dependency-free static HTML/CSS/JS (no CDN, no build step).

### `data/` — runtime (gitignored)
- `nyx.db` — the SQLite database.
- `backups/` — manual snapshot destination.

### `scripts/`
- `dev.js` — run backend for development.
- `seed.js` — seed default config + lore templates on first setup.
- `backup-db.sh` — copy the db to `data/backups/`.

---

## Navigation guidance
- **"Where does behavior live?"** → `src/core/`.
- **"Where is context built?"** → `src/context/`.
- **"Where are LLM calls?"** → `src/providers/`.
- **"Where is data stored/edited?"** → `src/memory/` + `admin/` (runtime: `data/`).
- **"Where is the Streamer.bot bridge?"** → `streamer-bot/`.
