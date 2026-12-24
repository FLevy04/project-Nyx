'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'viewer',
  first_seen INTEGER NOT NULL,
  last_active INTEGER NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  meta_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS chat_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL,
  user_id TEXT,
  username TEXT,
  message TEXT NOT NULL,
  channel TEXT,
  source TEXT,
  created_at INTEGER NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_chat_history_created_at ON chat_history(created_at);
CREATE INDEX IF NOT EXISTS idx_chat_history_user_id ON chat_history(user_id);

CREATE TABLE IF NOT EXISTS snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  user_id TEXT,
  summary TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_snapshots_created_at ON snapshots(created_at);

CREATE TABLE IF NOT EXISTS memory_auto (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL,
  subject_id TEXT,
  conclusion TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_auto_scope ON memory_auto(scope, subject_id);

CREATE TABLE IF NOT EXISTS lore_core (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  content TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS lore_knowledge (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL,
  key TEXT NOT NULL,
  content TEXT NOT NULL,
  keywords_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  UNIQUE(category, key)
);

CREATE TABLE IF NOT EXISTS responses_unique (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  trigger TEXT,
  response TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(user_id, trigger)
);

CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS expressions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  trigger_condition TEXT NOT NULL,
  visual_style TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
`;

const MIGRATIONS = {
  // v2: enforce event_id uniqueness; keep the lowest id on pre-existing duplicates.
  2: `
    DELETE FROM chat_history
    WHERE id NOT IN (SELECT MIN(id) FROM chat_history GROUP BY event_id);
    DELETE FROM snapshots
    WHERE id NOT IN (SELECT MIN(id) FROM snapshots GROUP BY event_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_history_event_id ON chat_history(event_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_snapshots_event_id ON snapshots(event_id);
  `,
  // v3: record reply outcome per chat event so failed attempts can be retried.
  3: (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(chat_history)').all().map((c) => c.name));
    if (!columns.has('reply_state')) {
      db.exec("ALTER TABLE chat_history ADD COLUMN reply_state TEXT NOT NULL DEFAULT 'none'");
    }
    if (!columns.has('reply_text')) {
      db.exec('ALTER TABLE chat_history ADD COLUMN reply_text TEXT');
    }
  },
  // v4: record reply outcome per activity snapshot (non-chat proactive replies).
  4: (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(snapshots)').all().map((c) => c.name));
    if (!columns.has('reply_state')) {
      db.exec("ALTER TABLE snapshots ADD COLUMN reply_state TEXT NOT NULL DEFAULT 'none'");
    }
    if (!columns.has('reply_text')) {
      db.exec('ALTER TABLE snapshots ADD COLUMN reply_text TEXT');
    }
  }
};

function initSchema(db, schemaVersion) {
  const current = Number(db.prepare('PRAGMA user_version').get().user_version);
  if (current > schemaVersion) {
    throw new Error(`Database schema version ${current} is newer than supported ${schemaVersion}`);
  }
  if (current === schemaVersion) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (current === 0) db.exec(SCHEMA_SQL);
    for (let version = Math.max(current, 1) + 1; version <= schemaVersion; version++) {
      const migration = MIGRATIONS[version];
      if (typeof migration === 'function') migration(db);
      else if (migration) db.exec(migration);
    }
    db.exec(`PRAGMA user_version = ${schemaVersion}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function openDatabase(config) {
  const dbPath = config.db.path;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  // Durability trade-off: losing a recent stream chat row on crash is acceptable.
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    initSchema(db, config.db.schemaVersion);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

module.exports = { openDatabase, initSchema, SCHEMA_SQL };
