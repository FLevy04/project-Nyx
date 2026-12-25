'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { loadConfig } = require('../src/config');
const { openDatabase } = require('../src/memory/db');
const { seed } = require('../scripts/seed');
const { createBrain } = require('../src/core/brain');
const { createServer } = require('../src/index');
const { createLogger } = require('../src/utils/logger');
const { normalizeEvent } = require('../src/routes/events');

const EXPECTED_TABLES = [
  'users', 'chat_history', 'snapshots', 'memory_auto',
  'lore_core', 'lore_knowledge', 'responses_unique', 'rules', 'expressions'
];

function makeContext(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-phase0-'));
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

test('config loads defaults and applies env overrides with validation', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-config-'));
  try {
    const cfg = loadConfig({
      cwd: tmpDir,
      env: { PORT: '9797', DB_PATH: 'custom/brain.db', ADMIN_ENABLED: 'true', ADMIN_TOKEN: 'test-token' },
      envFile: path.join(tmpDir, 'missing.env')
    });
    assert.equal(cfg.server.port, 9797);
    assert.equal(cfg.db.path, path.join(tmpDir, 'custom/brain.db'));
    assert.equal(cfg.admin.enabled, true);
    assert.deepEqual(cfg.modes, ['reactive', 'greeting', 'proactive']);
    assert.equal(cfg.auth.token, '');

    assert.throws(() => loadConfig({ cwd: tmpDir, env: { PORT: '99999' }, envFile: path.join(tmpDir, 'missing.env') }), /Invalid server.port/);
    assert.throws(() => loadConfig({ cwd: tmpDir, env: { ADMIN_ENABLED: 'maybe' }, envFile: path.join(tmpDir, 'missing.env') }), /Invalid ADMIN_ENABLED/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('an existing .env file is loaded without throwing', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-config-'));
  try {
    const envFile = path.join(tmpDir, '.env');
    fs.writeFileSync(envFile, 'HOST=0.0.0.0\nPORT=9999\nTRIGGER_NAMES=Nyx, Astra\n');
    const cfg = loadConfig({
      cwd: tmpDir,
      envFile,
      env: { DB_PATH: path.join(tmpDir, 'test.db') }
    });
    assert.equal(cfg.server.host, '0.0.0.0');
    assert.equal(cfg.server.port, 9999);
    assert.deepEqual(cfg.reactive.triggerNames, ['Nyx', 'Astra']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('empty GROQ_BASE_URL falls back to the default provider endpoint', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-config-'));
  try {
    const cfg = loadConfig({
      cwd: tmpDir,
      env: { GROQ_BASE_URL: '' },
      envFile: path.join(tmpDir, 'missing.env')
    });
    assert.equal(
      cfg.providerSettings.quality.baseUrl,
      'https://api.groq.com/openai/v1/chat/completions'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('legacy top-level userId/userName payloads keep the real viewer identity', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-config-'));
  try {
    const cfg = loadConfig({
      cwd: tmpDir,
      env: { DB_PATH: path.join(tmpDir, 'test.db') },
      envFile: path.join(tmpDir, 'missing.env')
    });
    const event = normalizeEvent({
      type: 'chat',
      userId: 'u1',
      userName: 'viewer',
      message: 'hello'
    }, cfg);
    assert.deepEqual(event.user, { id: 'u1', name: 'viewer' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SQLite schema initializes all tables once and seeding inserts generic rules', () => {
  const ctx = makeContext();
  try {
    const tables = ctx.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r.name);
    for (const table of EXPECTED_TABLES) assert.ok(tables.includes(table), `missing table ${table}`);
    assert.equal(Number(ctx.db.prepare('PRAGMA user_version').get().user_version), ctx.config.db.schemaVersion);

    seed(ctx.config, ctx.db);
    seed(ctx.config, ctx.db); // idempotent
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM rules').get().c), 3);
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM lore_core').get().c), 0);
  } finally {
    ctx.db.close();
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true });
  }
});

test('health and chat event roundtrip persist data and return empty Phase 0 decision', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  try {
    const health = await request(port, 'GET', '/health');
    assert.equal(health.statusCode, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.phase, ctx.config.phase);
    assert.equal(health.body.authRequired, false);

    const first = await request(port, 'POST', '/events', {
      type: 'chat',
      eventId: 'evt-1',
      user: { id: 'u1', name: 'viewer' },
      message: 'hello there'
    });
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.body, { ok: true, eventId: 'evt-1', duplicate: false, mode: 'none', reply: null, overlay: [], meta: {} });

    const second = await request(port, 'POST', '/events', {
      type: 'chat',
      user: 'u1',
      message: 'second message'
    });
    assert.equal(second.statusCode, 200);

    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM chat_history').get().c), 2);
    const user = ctx.db.prepare('SELECT * FROM users WHERE user_id = ?').get('u1');
    assert.equal(user.message_count, 2);
    assert.equal(user.username, 'u1');
  } finally {
    await ctx.close();
  }
});

test('non-chat events persist as snapshots without incrementing user stats', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'gacha',
      user: { id: 'u2', name: 'player' },
      payload: { outcome: 'lost', delta: -10 }
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.mode, 'none');

    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM snapshots').get().c), 1);
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM chat_history').get().c), 0);
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM users').get().c), 0);
  } finally {
    await ctx.close();
  }
});

test('backend token is enforced when configured', async () => {
  const ctx = makeContext({ env: { BACKEND_TOKEN: 'secret-token' } });
  const port = await ctx.listen();
  try {
    const health = await request(port, 'GET', '/health');
    assert.equal(health.body.authRequired, true);

    const missing = await request(port, 'POST', '/events', { type: 'chat', message: 'hi' });
    assert.equal(missing.statusCode, 401);
    assert.equal(missing.body.error.code, 'unauthorized');

    const wrong = await request(port, 'POST', '/events', { type: 'chat', message: 'hi' }, 'wrong');
    assert.equal(wrong.statusCode, 401);

    const ok = await request(port, 'POST', '/events', { type: 'chat', message: 'hi' }, 'secret-token');
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body.ok, true);
  } finally {
    await ctx.close();
  }
});

test('invalid requests return structured errors', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  try {
    const badType = await request(port, 'POST', '/events', { type: 'unknown', message: 'hi' });
    assert.equal(badType.statusCode, 400);
    assert.equal(badType.body.error.code, 'invalid_event_type');

    const emptyMessage = await request(port, 'POST', '/events', { type: 'chat', message: '  ' });
    assert.equal(emptyMessage.statusCode, 400);
    assert.equal(emptyMessage.body.error.code, 'invalid_message');

    const malformed = await request(port, 'POST', '/events', '{not-json');
    assert.equal(malformed.statusCode, 400);
    assert.equal(malformed.body.error.code, 'invalid_json');

    const tooLarge = await request(port, 'POST', '/events', { type: 'chat', message: 'x'.repeat(70000) });
    assert.equal(tooLarge.statusCode, 413);
    assert.equal(tooLarge.body.error.code, 'payload_too_large');

    const notFound = await request(port, 'GET', '/nope');
    assert.equal(notFound.statusCode, 404);
    assert.equal(notFound.body.error.code, 'not_found');
  } finally {
    await ctx.close();
  }
});
