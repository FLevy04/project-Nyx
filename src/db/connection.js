import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Raised when a database schema is newer than this codebase understands.
 */
export class DatabaseVersionError extends Error {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(message);
    this.name = 'DatabaseVersionError';
  }
}

/**
 * Versioned migrations. Version 1 is the Phase 0 baseline; version 2 adds the
 * full editable content schema without seeding character or lore data.
 *
 * @type {Array<{ version: number, name: string, up: (db: DatabaseSync) => void }>}
 */
export const MIGRATIONS = [
  {
    version: 1,
    name: 'baseline',
    up(db) {
      db.exec('SELECT 1;');
    },
  },
  {
    version: 2,
    name: 'content_schema',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS character (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          name TEXT NOT NULL,
          core_prompt TEXT NOT NULL,
          language TEXT NOT NULL,
          style_rules TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS lore (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL CHECK (kind IN ('core', 'knowledge')),
          keyword TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          priority INTEGER NOT NULL DEFAULT 0,
          always_include INTEGER NOT NULL DEFAULT 0 CHECK (always_include IN (0, 1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_lore_order ON lore(enabled, priority DESC, id ASC);

        CREATE TABLE IF NOT EXISTS viewer_overrides (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL,
          user_id TEXT,
          tone_prompt TEXT NOT NULL,
          notes TEXT NOT NULL DEFAULT '',
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_viewer_overrides_username_lower
          ON viewer_overrides (LOWER(username));
        CREATE INDEX IF NOT EXISTS idx_viewer_overrides_user_id
          ON viewer_overrides (user_id);

        CREATE TABLE IF NOT EXISTS endpoint_configs (
          endpoint TEXT PRIMARY KEY,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          max_chars INTEGER NOT NULL CHECK (max_chars > 0),
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS endpoint_rules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          endpoint TEXT NOT NULL,
          title TEXT NOT NULL,
          instruction TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          priority INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_endpoint_rules_order
          ON endpoint_rules(endpoint, enabled, priority DESC, id ASC);

        CREATE TABLE IF NOT EXISTS templates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          endpoint TEXT NOT NULL,
          purpose TEXT NOT NULL DEFAULT 'fallback',
          content TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          priority INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_templates_order
          ON templates(endpoint, purpose, enabled, priority DESC, id ASC);

        CREATE TABLE IF NOT EXISTS required_mentions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          endpoint TEXT NOT NULL,
          label TEXT NOT NULL,
          needle TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_required_mentions_endpoint
          ON required_mentions(endpoint, enabled, id ASC);

        CREATE TABLE IF NOT EXISTS autochat_topics (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          facts TEXT NOT NULL,
          must_include TEXT NOT NULL DEFAULT '',
          fallback_text TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          weight REAL NOT NULL DEFAULT 1 CHECK (weight >= 0),
          cooldown_minutes INTEGER NOT NULL DEFAULT 0 CHECK (cooldown_minutes >= 0),
          last_used_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_autochat_topics_enabled
          ON autochat_topics(enabled, id ASC);

        CREATE TABLE IF NOT EXISTS global_links (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          label TEXT NOT NULL,
          url TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_global_links_enabled
          ON global_links(enabled, id ASC);

        CREATE TABLE IF NOT EXISTS stream_sessions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          broadcast_id TEXT,
          title TEXT NOT NULL,
          game TEXT NOT NULL DEFAULT '',
          started_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_stream_sessions_single_active
          ON stream_sessions(active) WHERE active = 1;
        CREATE INDEX IF NOT EXISTS idx_stream_sessions_started
          ON stream_sessions(started_at DESC, id DESC);

        CREATE TABLE IF NOT EXISTS generation_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          request_id TEXT NOT NULL,
          endpoint TEXT NOT NULL,
          viewer TEXT,
          input_chars INTEGER NOT NULL DEFAULT 0 CHECK (input_chars >= 0),
          reply_text TEXT,
          reply_kind TEXT,
          provider TEXT,
          model TEXT,
          error_code TEXT,
          latency_ms INTEGER,
          topic_id INTEGER REFERENCES autochat_topics(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_generation_logs_created
          ON generation_logs(created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_generation_logs_request
          ON generation_logs(request_id);
        CREATE INDEX IF NOT EXISTS idx_generation_logs_endpoint
          ON generation_logs(endpoint, created_at DESC);
      `);
    },
  },
];

/**
 * @param {DatabaseSync} db
 * @returns {number}
 */
export function getSchemaVersion(db) {
  const row = db.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations').get();
  return Number(row.version);
}

/**
 * Apply pending migrations inside transactions. Safe to call repeatedly.
 *
 * @param {DatabaseSync} db
 * @param {Array<{ version: number, name: string, up: (db: DatabaseSync) => void }>} [migrations]
 * @returns {number} resulting schema version
 */
export function runMigrations(db, migrations = MIGRATIONS) {
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  const seen = new Set();
  for (const migration of sorted) {
    if (!Number.isSafeInteger(migration.version) || migration.version < 1) {
      throw new Error('Migration versions must be positive integers.');
    }
    if (seen.has(migration.version)) {
      throw new Error(`Duplicate migration version: ${migration.version}`);
    }
    seen.add(migration.version);
  }

  const latestSupported = sorted.length > 0 ? sorted[sorted.length - 1].version : 0;

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db.prepare('SELECT version FROM schema_migrations ORDER BY version ASC').all();
  const appliedVersions = new Set(appliedRows.map((row) => Number(row.version)));
  const highestApplied = appliedRows.length > 0 ? Number(appliedRows[appliedRows.length - 1].version) : 0;

  if (highestApplied > latestSupported) {
    throw new DatabaseVersionError(
      `Database schema version ${highestApplied} is newer than supported version ${latestSupported}.`,
    );
  }

  const insertMigration = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
  );

  for (const migration of sorted) {
    if (appliedVersions.has(migration.version)) continue;

    db.exec('BEGIN IMMEDIATE;');
    try {
      migration.up(db);
      insertMigration.run(migration.version, migration.name, new Date().toISOString());
      db.exec('COMMIT;');
    } catch (error) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback errors so the original migration error is preserved.
      }
      throw error;
    }
  }

  return getSchemaVersion(db);
}

/**
 * Open SQLite with project PRAGMAs and run versioned migrations.
 *
 * @param {{ dbPath: string, migrations?: Array<{ version: number, name: string, up: (db: DatabaseSync) => void }>, busyTimeoutMs?: number }} options
 * @returns {DatabaseSync}
 */
export function openDatabase(options) {
  const { dbPath, migrations = MIGRATIONS, busyTimeoutMs = 5000 } = options;
  if (typeof dbPath !== 'string' || !dbPath.trim()) {
    throw new Error('dbPath must be a non-empty string.');
  }
  if (!Number.isSafeInteger(busyTimeoutMs) || busyTimeoutMs < 0) {
    throw new Error('busyTimeoutMs must be a non-negative integer.');
  }

  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA journal_mode = WAL;');
    runMigrations(db, migrations);
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // Preserve the original startup error.
    }
    throw error;
  }
}
