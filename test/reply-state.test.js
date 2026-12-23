'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { loadConfig } = require('../src/config');
const { openDatabase } = require('../src/memory/db');
const { createBrain } = require('../src/core/brain');
const { createServer } = require('../src/index');
const { createLogger } = require('../src/utils/logger');
const { ProviderError } = require('../src/providers/errors');

function makeContext(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-reply-state-'));
  const env = Object.assign({
    DB_PATH: path.join(tmpDir, 'test.db'),
    BACKEND_TOKEN: '',
    TRIGGER_NAMES: 'Astra'
  }, overrides.env);
  const config = loadConfig({ cwd: tmpDir, env, envFile: path.join(tmpDir, '.env') });
  const log = createLogger('error');
  const db = openDatabase(config);
  const calls = [];
  const provider = overrides.provider || {
    async generate() {
      calls.push(1);
      return 'One short reply.';
    }
  };
  const brain = createBrain({ config, db, log, provider });
  const server = createServer({ config, db, brain, log });
  return {
    tmpDir,
    config,
    db,
    calls,
    server,
    async listen() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      return server.address().port;
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => {
          db.close();
          fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
          resolve();
        });
      });
    }
  };
}

function request(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = {};
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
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

test('failed provider attempt is retryable with the same eventId', async () => {
  let calls = 0;
  const flaky = {
    async generate() {
      calls++;
      if (calls === 1) throw new ProviderError(429, 'provider_rate_limited', 'rate limited');
      return 'Recovered reply.';
    }
  };
  const ctx = makeContext({ provider: flaky });
  const port = await ctx.listen();
  const payload = { type: 'chat', eventId: 'retry-failed', user: { id: 'u1', name: 'viewer' }, message: 'Astra, hi' };
  try {
    const first = await request(port, 'POST', '/events', payload);
    assert.equal(first.statusCode, 429);
    assert.equal(first.body.error.code, 'provider_rate_limited');
    assert.equal(ctx.db.prepare('SELECT reply_state FROM chat_history WHERE event_id = ?').get('retry-failed').reply_state, 'failed');

    const retry = await request(port, 'POST', '/events', payload);
    assert.equal(retry.statusCode, 200);
    assert.equal(retry.body.duplicate, true);
    assert.equal(retry.body.mode, 'reactive');
    assert.equal(retry.body.reply, 'Recovered reply.');
    assert.equal(calls, 2);
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM chat_history').get().c), 1);
    const row = ctx.db.prepare('SELECT reply_state, reply_text FROM chat_history WHERE event_id = ?').get('retry-failed');
    assert.equal(row.reply_state, 'replied');
    assert.equal(row.reply_text, 'Recovered reply.');
  } finally {
    await ctx.close();
  }
});

test('successful reply is idempotent on same-eventId retry', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  const payload = { type: 'chat', eventId: 'retry-success', user: { id: 'u2', name: 'viewer' }, message: 'Astra, hello' };
  try {
    const first = await request(port, 'POST', '/events', payload);
    assert.equal(first.statusCode, 200);
    assert.equal(first.body.mode, 'reactive');
    assert.equal(first.body.reply, 'One short reply.');

    const retry = await request(port, 'POST', '/events', payload);
    assert.equal(retry.statusCode, 200);
    assert.equal(retry.body.duplicate, true);
    assert.equal(retry.body.mode, 'none');
    assert.equal(retry.body.reply, null);
    assert.equal(retry.body.meta.skipped, 'already_replied');
    assert.equal(ctx.calls.length, 1);
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM chat_history').get().c), 1);
  } finally {
    await ctx.close();
  }
});

test('non-triggered chat stays in none state without extra writes', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  const payload = { type: 'chat', eventId: 'no-reply', user: { id: 'u3', name: 'viewer' }, message: 'just chatting' };
  try {
    const first = await request(port, 'POST', '/events', payload);
    const retry = await request(port, 'POST', '/events', payload);
    assert.equal(first.body.mode, 'none');
    assert.equal(retry.body.mode, 'none');
    assert.equal(ctx.calls.length, 0);
    assert.equal(ctx.db.prepare('SELECT reply_state FROM chat_history WHERE event_id = ?').get('no-reply').reply_state, 'none');
  } finally {
    await ctx.close();
  }
});

test('v2 to v3 migration adds reply columns, preserves de-duplication, and is idempotent', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-v3-migration-'));
  const dbPath = path.join(tmpDir, 'v2.db');
  const config = loadConfig({
    cwd: tmpDir,
    env: { DB_PATH: dbPath, TRIGGER_NAMES: 'Astra' },
    envFile: path.join(tmpDir, '.env')
  });
  config.db.schemaVersion = 2;
  const v2 = openDatabase(config);
  try {
    assert.equal(Number(v2.prepare('PRAGMA user_version').get().user_version), 2);
    v2.prepare('INSERT INTO chat_history (event_id, message, created_at) VALUES (?, ?, ?)')
      .run('dup-v2', 'first', 1);
  } finally {
    v2.close();
  }

  config.db.schemaVersion = 3;
  const db = openDatabase(config);
  const log = createLogger('error');
  const brain = createBrain({ config, db, log, provider: { async generate() { return 'Migrated reply.'; } } });
  const server = createServer({ config, db, brain, log });
  try {
    assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), 3);
    const columns = db.prepare('PRAGMA table_info(chat_history)').all().map((c) => c.name);
    assert.ok(columns.includes('reply_state'));
    assert.ok(columns.includes('reply_text'));
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM chat_history').get().c), 1);
    assert.equal(db.prepare('SELECT reply_state FROM chat_history WHERE event_id = ?').get('dup-v2').reply_state, 'none');

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const payload = { type: 'chat', eventId: 'dup-v2', user: { id: 'u4', name: 'viewer' }, message: 'Astra, hi' };
    const first = await request(port, 'POST', '/events', payload);
    assert.equal(first.body.duplicate, true);
    assert.equal(first.body.mode, 'reactive');
    const retry = await request(port, 'POST', '/events', payload);
    assert.equal(retry.body.meta.skipped, 'already_replied');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM chat_history').get().c), 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
