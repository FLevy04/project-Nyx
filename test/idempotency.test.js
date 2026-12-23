'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');

const { loadConfig } = require('../src/config');
const { openDatabase, SCHEMA_SQL } = require('../src/memory/db');
const { createBrain } = require('../src/core/brain');
const { createServer } = require('../src/index');
const { createLogger } = require('../src/utils/logger');

function makeContext(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-idempotency-'));
  const env = Object.assign({ DB_PATH: path.join(tmpDir, 'test.db'), BACKEND_TOKEN: '' }, overrides.env);
  const config = loadConfig({ cwd: tmpDir, env, envFile: path.join(tmpDir, '.env') });
  const log = createLogger('error');
  const db = openDatabase(config);
  const brain = createBrain({ config, db, log });
  const server = createServer({ config, db, brain, log });
  return {
    tmpDir,
    config,
    db,
    server,
    async listen() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      return server.address().port;
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => {
          db.close();
          fs.rmSync(tmpDir, { recursive: true, force: true });
          resolve();
        });
      });
    }
  };
}

function request(port, method, urlPath, body, token) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const headers = {};
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (token) headers['X-Backend-Token'] = token;
    const req = http.request({ hostname: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve({ statusCode: res.statusCode, body: raw ? JSON.parse(raw) : null });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('duplicate chat eventId is not persisted twice and does not double-count', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  const payload = {
    type: 'chat',
    eventId: 'retry-chat-1',
    user: { id: 'u-dup', name: 'viewer' },
    message: 'hello'
  };
  try {
    const first = await request(port, 'POST', '/events', payload);
    const second = await request(port, 'POST', '/events', payload);
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 200);
    assert.equal(first.body.duplicate, false);
    assert.equal(second.body.duplicate, true);
    assert.equal(first.body.eventId, 'retry-chat-1');
    assert.equal(second.body.eventId, 'retry-chat-1');
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM chat_history').get().c), 1);
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM users').get().c), 1);
    assert.equal(ctx.db.prepare('SELECT message_count FROM users WHERE user_id = ?').get('u-dup').message_count, 1);
  } finally {
    await ctx.close();
  }
});

test('duplicate non-chat eventId is not persisted twice', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  const payload = { type: 'gacha', eventId: 'retry-gacha-1', user: { id: 'u-g', name: 'player' } };
  try {
    const first = await request(port, 'POST', '/events', payload);
    const second = await request(port, 'POST', '/events', payload);
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 200);
    assert.equal(first.body.duplicate, false);
    assert.equal(second.body.duplicate, true);
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM snapshots').get().c), 1);
  } finally {
    await ctx.close();
  }
});

test('v1 to v2 migration de-duplicates rows, adds unique indexes, and is idempotent', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-migration-'));
  const dbPath = path.join(tmpDir, 'v1.db');
  const config = loadConfig({ cwd: tmpDir, env: { DB_PATH: dbPath }, envFile: path.join(tmpDir, '.env') });
  config.db.schemaVersion = 2; // pin to v2 so this test exercises the v1->v2 step specifically
  const v1 = new DatabaseSync(dbPath);
  try {
    v1.exec(SCHEMA_SQL);
    v1.exec('PRAGMA user_version = 1');
    const insertChat = v1.prepare('INSERT INTO chat_history (event_id, message, created_at) VALUES (?, ?, ?)');
    insertChat.run('dup-chat', 'first', 1);
    insertChat.run('dup-chat', 'second', 2);
    insertChat.run('dup-chat', 'third', 3);
    insertChat.run('unique-chat', 'only', 4);
    const insertSnapshot = v1.prepare('INSERT INTO snapshots (event_id, event_type, created_at) VALUES (?, ?, ?)');
    insertSnapshot.run('dup-snap', 'gacha', 1);
    insertSnapshot.run('dup-snap', 'gacha', 2);
  } finally {
    v1.close();
  }

  const db = openDatabase(config);
  try {
    assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), 2);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM chat_history').get().c), 2);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM snapshots').get().c), 1);
    assert.equal(db.prepare("SELECT message FROM chat_history WHERE event_id = 'dup-chat'").get().message, 'first');

    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE '%event_id%'").all().map((r) => r.name);
    assert.ok(indexes.includes('idx_chat_history_event_id'));
    assert.ok(indexes.includes('idx_snapshots_event_id'));
  } finally {
    db.close();
  }

  // Reopening at v2 is a no-op and does not throw.
  const reopened = openDatabase(config);
  try {
    assert.equal(Number(reopened.prepare('PRAGMA user_version').get().user_version), 2);
    assert.equal(Number(reopened.prepare('SELECT COUNT(*) AS c FROM chat_history').get().c), 2);
  } finally {
    reopened.close();
  }

  // Future schema versions are still refused.
  const future = new DatabaseSync(dbPath);
  try {
    future.exec('PRAGMA user_version = 3');
  } finally {
    future.close();
  }
  assert.throws(() => openDatabase(config), /newer than supported/);
  fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test('chat followed by gacha/patpat/donation persists correctly', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  try {
    const events = [
      { type: 'chat', eventId: 'e-chat', user: { id: 'u1', name: 'viewer' }, message: 'hi' },
      { type: 'gacha', eventId: 'e-gacha', user: { id: 'u1', name: 'viewer' } },
      { type: 'patpat', eventId: 'e-patpat', user: { id: 'u1', name: 'viewer' } },
      { type: 'donation', eventId: 'e-dono', user: { id: 'u1', name: 'viewer' } }
    ];
    for (const event of events) {
      const res = await request(port, 'POST', '/events', event);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.duplicate, false);
    }
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM chat_history').get().c), 1);
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM snapshots').get().c), 3);
    assert.equal(ctx.db.prepare('SELECT message_count FROM users WHERE user_id = ?').get('u1').message_count, 1);
  } finally {
    await ctx.close();
  }
});

test('token and validation error shapes are unchanged', async () => {
  const ctx = makeContext({ env: { BACKEND_TOKEN: 'secret-token' } });
  const port = await ctx.listen();
  try {
    const unauthorized = await request(port, 'POST', '/events', { type: 'chat', message: 'hi' });
    assert.equal(unauthorized.statusCode, 401);
    assert.deepEqual(unauthorized.body, { ok: false, error: { code: 'unauthorized', message: 'Invalid or missing backend token' } });

    const badType = await request(port, 'POST', '/events', { type: 'nope' }, 'secret-token');
    assert.equal(badType.statusCode, 400);
    assert.equal(badType.body.error.code, 'invalid_event_type');

    const tooLarge = await request(port, 'POST', '/events', { type: 'chat', message: 'x'.repeat(70000) }, 'secret-token');
    assert.equal(tooLarge.statusCode, 413);
    assert.equal(tooLarge.body.error.code, 'payload_too_large');
  } finally {
    await ctx.close();
  }
});

test('persistent SQLITE_BUSY maps to 503 database_busy', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  const blocker = new DatabaseSync(ctx.config.db.path);
  try {
    ctx.db.exec('PRAGMA busy_timeout = 0');
    blocker.exec('PRAGMA busy_timeout = 0');
    blocker.exec('BEGIN IMMEDIATE');
    const res = await request(port, 'POST', '/events', { type: 'chat', eventId: 'busy-1', message: 'hi' });
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.body, { ok: false, error: { code: 'database_busy', message: 'Database is busy' } });
  } finally {
    blocker.exec('ROLLBACK');
    blocker.close();
    await ctx.close();
  }
});
