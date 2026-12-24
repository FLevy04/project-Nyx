'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { loadConfig, validate } = require('../src/config');
const { openDatabase } = require('../src/memory/db');
const { createBrain } = require('../src/core/brain');
const { createServer } = require('../src/index');
const { createLogger } = require('../src/utils/logger');
const { buildSnapshot, formatSnapshot } = require('../src/context/snapshot');
const { ProviderError } = require('../src/providers/errors');

function makeContext(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-p4-fixes-'));
  const env = Object.assign({
    DB_PATH: path.join(tmpDir, 'test.db'),
    BACKEND_TOKEN: '',
    TRIGGER_NAMES: 'Astra',
    REACTIVE_COOLDOWN_MS: '0',
    GREETING_ENABLED: 'false',
    PROACTIVE_ENABLED: 'true'
  }, overrides.env);
  const config = loadConfig({ cwd: tmpDir, env, envFile: path.join(tmpDir, '.env') });
  if (overrides.proactive) Object.assign(config.proactive, overrides.proactive);
  if (overrides.greeting) Object.assign(config.greeting, overrides.greeting);
  const log = createLogger('error');
  const db = openDatabase(config);
  const qualityCalls = [];
  const cheapCalls = [];
  const quality = {
    async generate() {
      qualityCalls.push(1);
      return 'Quality reply.';
    }
  };
  let cheapCount = 0;
  const cheap = overrides.cheap || {
    async generate() {
      cheapCount++;
      cheapCalls.push(1);
      return 'Proactive nudge.';
    }
  };
  const brain = createBrain({ config, db, log, provider: quality, cheapProvider: cheap });
  const server = createServer({ config, db, brain, log });
  return {
    tmpDir,
    config,
    db,
    qualityCalls,
    cheapCalls,
    brain,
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

function seedWindowEvent(db, eventId, now, offsetMs = 5000, extra = {}) {
  db.prepare(`
    INSERT INTO snapshots (event_id, event_type, user_id, payload_json, created_at, reply_state, reply_text)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    eventId, extra.type || 'gacha', extra.userId || 'u1',
    JSON.stringify(extra.payload || { outcome: 'lost' }),
    now - offsetMs,
    extra.replyState || 'none',
    extra.replyText || null
  );
}

test('Fix 1: duplicate gacha eventId produces one proactive reply', async () => {
  const ctx = makeContext({ proactive: { cooldownMs: 0 } });
  const now = Date.now();
  seedWindowEvent(ctx.db, 'seed-activity', now, 5000);
  const port = await ctx.listen();
  const payload = { type: 'gacha', eventId: 'gacha-dup', user: { id: 'u1', name: 'u1' } };
  try {
    const first = await request(port, 'POST', '/events', payload);
    assert.equal(first.statusCode, 200);
    assert.equal(first.body.mode, 'proactive');
    assert.equal(first.body.reply, 'Proactive nudge.');

    const second = await request(port, 'POST', '/events', payload);
    assert.equal(second.statusCode, 200);
    assert.equal(second.body.duplicate, true);
    assert.equal(second.body.mode, 'none');
    assert.equal(second.body.meta.skipped, 'already_replied');
    assert.equal(ctx.cheapCalls.length, 1);

    const row = ctx.db.prepare('SELECT reply_state, reply_text FROM snapshots WHERE event_id = ?').get('gacha-dup');
    assert.equal(row.reply_state, 'replied');
    assert.equal(row.reply_text, 'Proactive nudge.');
  } finally {
    await ctx.close();
  }
});

test('Fix 1: failed gacha proactive attempt is retryable with the same eventId', async () => {
  let calls = 0;
  const flaky = {
    async generate() {
      calls++;
      if (calls === 1) throw new ProviderError(429, 'provider_rate_limited', 'limited');
      return 'Recovered proactive.';
    }
  };
  const ctx = makeContext({ cheap: flaky, proactive: { cooldownMs: 0 } });
  const now = Date.now();
  seedWindowEvent(ctx.db, 'seed-activity', now, 5000);
  const port = await ctx.listen();
  const payload = { type: 'gacha', eventId: 'gacha-retry', user: { id: 'u1', name: 'u1' } };
  try {
    const first = await request(port, 'POST', '/events', payload);
    assert.equal(first.statusCode, 429);
    assert.equal(ctx.db.prepare('SELECT reply_state FROM snapshots WHERE event_id = ?').get('gacha-retry').reply_state, 'failed');

    const retry = await request(port, 'POST', '/events', payload);
    assert.equal(retry.statusCode, 200);
    assert.equal(retry.body.mode, 'proactive');
    assert.equal(retry.body.reply, 'Recovered proactive.');
    assert.equal(calls, 2);
    assert.equal(Number(ctx.db.prepare("SELECT COUNT(*) AS c FROM snapshots WHERE event_id = 'gacha-retry'").get().c), 1);
  } finally {
    await ctx.close();
  }
});

test('Fix 1: v3 to v4 migration adds snapshot reply columns and is idempotent', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-v4-migration-'));
  const dbPath = path.join(tmpDir, 'v3.db');
  const config = loadConfig({ cwd: tmpDir, env: { DB_PATH: dbPath }, envFile: path.join(tmpDir, '.env') });
  config.db.schemaVersion = 3;
  const v3 = openDatabase(config);
  try {
    assert.equal(Number(v3.prepare('PRAGMA user_version').get().user_version), 3);
    v3.prepare('INSERT INTO snapshots (event_id, event_type, user_id, created_at) VALUES (?, ?, ?, ?)')
      .run('pre-v4', 'gacha', 'u1', 1);
  } finally {
    v3.close();
  }

  config.db.schemaVersion = 4;
  const db = openDatabase(config);
  try {
    assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), 4);
    const columns = db.prepare('PRAGMA table_info(snapshots)').all().map((c) => c.name);
    assert.ok(columns.includes('reply_state'));
    assert.ok(columns.includes('reply_text'));
    assert.equal(db.prepare('SELECT reply_state FROM snapshots WHERE event_id = ?').get('pre-v4').reply_state, 'none');
  } finally {
    db.close();
  }

  const reopened = openDatabase(config);
  try {
    assert.equal(Number(reopened.prepare('PRAGMA user_version').get().user_version), 4);
  } finally {
    reopened.close();
  }
  fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test('Fix 1: snapshot emits selfLabel reply line after a replied event', () => {
  const ctx = makeContext({ proactive: { cooldownMs: 0 } });
  const now = Date.now();
  seedWindowEvent(ctx.db, 'evt-replied', now, 5000, {
    type: 'donation', replyState: 'replied', replyText: 'Thank you for the support.'
  });
  seedWindowEvent(ctx.db, 'evt-failed', now, 4000, {
    type: 'gacha', replyState: 'failed', replyText: 'Should not appear.'
  });
  try {
    const snap = buildSnapshot(ctx.db, { eventId: 'current', user: { id: 'other' } }, ctx.config, now);
    const formatted = formatSnapshot(snap, ctx.config);
    const lines = formatted.split('\n');
    const idx = lines.indexOf('- event donation by u1: {"outcome":"lost"}');
    assert.ok(idx >= 0);
    assert.equal(lines[idx + 1], '- bot: Thank you for the support.');
    assert.ok(!formatted.includes('Should not appear.'));
  } finally {
    ctx.db.close();
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Fix 2: greeting cooldown does not block proactive evaluation', async () => {
  const ctx = makeContext({
    greeting: { enabled: true, cooldownMs: 60000 },
    proactive: { cooldownMs: 0, minActivityEvents: 1 }
  });
  const now = Date.now();
  seedWindowEvent(ctx.db, 'seed-activity', now, 5000);
  const port = await ctx.listen();
  try {
    const first = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'g2-first', user: { id: 'v1', name: 'V1' }, message: 'hi'
    });
    assert.equal(first.body.mode, 'greeting');
    const second = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'g2-second', user: { id: 'v2', name: 'V2' }, message: 'hello'
    });
    assert.equal(second.body.mode, 'proactive');
    assert.equal(ctx.cheapCalls.length, 1);

    // Without activity, both decline and the greeting skip reason stays visible.
    const quiet = makeContext({ greeting: { enabled: true, cooldownMs: 60000 }, proactive: { minActivityEvents: 5 } });
    const qPort = await quiet.listen();
    try {
      await request(qPort, 'POST', '/events', {
        type: 'chat', eventId: 'g2-q1', user: { id: 'v1', name: 'V1' }, message: 'hi'
      });
      const declined = await request(qPort, 'POST', '/events', {
        type: 'chat', eventId: 'g2-q2', user: { id: 'v2', name: 'V2' }, message: 'hello'
      });
      assert.equal(declined.body.mode, 'none');
      assert.equal(declined.body.meta.skipped, 'greeting_cooldown');
    } finally {
      await quiet.close();
    }
  } finally {
    await ctx.close();
  }
});

test('Fix 3: live event timestamp never defeats the idle gate', async () => {
  const ctx = makeContext({ proactive: { minActivityEvents: 1, idleThresholdMs: 5000 } });
  const now = Date.now();
  seedWindowEvent(ctx.db, 'stale-window', now, 10000);
  const result = await ctx.brain.handle({
    eventId: 'idle-live', type: 'chat', user: { id: 'u1', name: 'u1' },
    message: 'hi', timestamp: now, duplicate: false
  }, now);
  assert.equal(result.mode, 'none');
  assert.equal(result.meta.skipped, 'idle');
  assert.equal(ctx.cheapCalls.length, 0);
  await ctx.close();
});

test('Fix 3: old pinned rows do not cause an idle skip', async () => {
  const ctx = makeContext({ proactive: { minActivityEvents: 1, idleThresholdMs: 5000 } });
  const now = Date.now();
  // Old pinned chat row for u1, fresh windowed activity by another user.
  ctx.db.prepare(`
    INSERT INTO chat_history (event_id, user_id, username, message, created_at)
    VALUES ('old-pinned', 'u1', 'u1', 'old cause', ?)
  `).run(now - 10000);
  seedWindowEvent(ctx.db, 'fresh-window', now, 1000, { userId: 'u2' });
  const result = await ctx.brain.handle({
    eventId: 'pin-idle', type: 'chat', user: { id: 'u1', name: 'u1' },
    message: 'hi', timestamp: now, duplicate: false
  }, now);
  assert.equal(result.mode, 'proactive');
  assert.equal(ctx.cheapCalls.length, 1);
  await ctx.close();
});

test('Fix 3: escalating cooldown yields 3 replies then quiet, and quiet period resets', async () => {
  const ctx = makeContext({ proactive: {
    cooldownMs: 1000,
    maxCooldownMs: 4000,
    minActivityEvents: 1,
    idleThresholdMs: 60000
  } });
  const t0 = Date.now();
  seedWindowEvent(ctx.db, 'window-anchor', t0, 500);
  const calls = [];
  for (let i = 0; i < 5; i++) {
    const now = t0 + 2000 + i * 2000;
    const result = await ctx.brain.handle({
      eventId: `esc-${i}`, type: 'chat', user: { id: 'u1', name: 'u1' },
      message: 'activity', timestamp: now, duplicate: false
    }, now);
    calls.push(result);
  }
  assert.equal(calls.filter((r) => r.mode === 'proactive').length, 3);
  assert.equal(calls[0].meta.cooldown, 1000);
  assert.equal(calls[1].meta.cooldown, 2000);
  assert.equal(calls[2].meta.skipped, 'proactive_cooldown');
  assert.equal(calls[2].meta.cooldown, 4000);
  assert.equal(calls[3].meta.cooldown, 4000);

  // Simulated gap > maxCooldownMs resets escalation back to the base cooldown.
  const afterGap = t0 + 2000 + 4 * 2000 + 10000;
  const reset = await ctx.brain.handle({
    eventId: 'esc-reset', type: 'chat', user: { id: 'u1', name: 'u1' },
    message: 'activity', timestamp: afterGap, duplicate: false
  }, afterGap);
  assert.equal(reset.mode, 'proactive');
  assert.equal(reset.meta.cooldown, ctx.config.proactive.cooldownMs);
  await ctx.close();
});

test('Fix 4: /health reports config.phase and config validates phase / maxCooldownMs', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  try {
    const health = await request(port, 'GET', '/health');
    assert.equal(health.statusCode, 200);
    assert.equal(health.body.phase, ctx.config.phase);
    assert.equal(health.body.phase, 5);
    assert.equal(health.body.schemaVersion, 4);
  } finally {
    await ctx.close();
  }
  const badPhase = Object.assign({}, ctx.config, { phase: 11 });
  assert.throws(() => validate(badPhase), /Invalid phase/);
  const badCooldown = Object.assign({}, ctx.config, {
    proactive: Object.assign({}, ctx.config.proactive, { maxCooldownMs: 1000, cooldownMs: 2000 })
  });
  assert.throws(() => validate(badCooldown), /Invalid proactive.maxCooldownMs/);
});
