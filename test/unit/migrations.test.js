import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DatabaseVersionError,
  MIGRATIONS,
  getSchemaVersion,
  openDatabase,
  runMigrations,
} from '../../src/db/connection.js';
import { withTempDirectory } from '../fixtures/test-env.js';

test('openDatabase applies PRAGMAs and baseline migration', async () => {
  await withTempDirectory(async (directory) => {
    const dbPath = join(directory, 'nested', 'nyx.db');
    const db = openDatabase({ dbPath });

    try {
      const journal = db.prepare('PRAGMA journal_mode').get();
      const foreignKeys = db.prepare('PRAGMA foreign_keys').get();
      const busyTimeout = db.prepare('PRAGMA busy_timeout').get();

      assert.equal(String(journal.journal_mode).toLowerCase(), 'wal');
      assert.equal(Number(foreignKeys.foreign_keys), 1);
      assert.equal(Number(busyTimeout.timeout), 5000);

      const rows = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all();
      assert.equal(rows.length, 2);
      assert.equal(Number(rows[0].version), 1);
      assert.equal(rows[0].name, 'baseline');
      assert.equal(Number(rows[1].version), 2);
      assert.equal(rows[1].name, 'content_schema');
      assert.equal(getSchemaVersion(db), 2);

      const tables = db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      ).all().map((row) => row.name);
      for (const expectedTable of [
        'autochat_topics',
        'character',
        'endpoint_configs',
        'endpoint_rules',
        'generation_logs',
        'global_links',
        'lore',
        'required_mentions',
        'schema_migrations',
        'settings',
        'stream_sessions',
        'templates',
        'viewer_overrides',
      ]) {
        assert.ok(tables.includes(expectedTable), `missing table ${expectedTable}`);
      }

      const characterCount = db.prepare('SELECT COUNT(*) AS count FROM character').get();
      const loreCount = db.prepare('SELECT COUNT(*) AS count FROM lore').get();
      assert.equal(Number(characterCount.count), 0);
      assert.equal(Number(loreCount.count), 0);
    } finally {
      db.close();
    }
  });
});

test('migrations are idempotent across repeated opens', async () => {
  await withTempDirectory(async (directory) => {
    const dbPath = join(directory, 'nyx.db');

    const first = openDatabase({ dbPath });
    first.close();

    const second = openDatabase({ dbPath });
    try {
      const count = second.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get();
      assert.equal(Number(count.count), 2);
      assert.equal(runMigrations(second, MIGRATIONS), 2);
      assert.equal(getSchemaVersion(second), 2);
    } finally {
      second.close();
    }
  });
});

test('openDatabase rejects a database newer than supported code', async () => {
  await withTempDirectory(async (directory) => {
    const dbPath = join(directory, 'future.db');
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
      INSERT INTO schema_migrations (version, name, applied_at)
      VALUES (999, 'future', '2030-01-01T00:00:00.000Z');
    `);
    raw.close();

    assert.throws(
      () => openDatabase({ dbPath }),
      (error) => error instanceof DatabaseVersionError && /newer than supported/.test(error.message),
    );
  });
});

test('a failing migration rolls back its transaction', async () => {
  await withTempDirectory(async (directory) => {
    const dbPath = join(directory, 'rollback.db');
    const db = openDatabase({ dbPath });

    try {
      const failingMigrations = [
        ...MIGRATIONS,
        {
          version: 3,
          name: 'broken',
          up(database) {
            database.exec('CREATE TABLE should_not_exist (id INTEGER PRIMARY KEY);');
            throw new Error('intentional migration failure');
          },
        },
      ];

      assert.throws(() => runMigrations(db, failingMigrations), /intentional migration failure/);
      assert.equal(getSchemaVersion(db), 2);

      const table = db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'should_not_exist'",
      ).get();
      assert.equal(table, undefined);
    } finally {
      db.close();
    }
  });
});
