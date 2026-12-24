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
const { createDomesticProvider } = require('../src/providers/domestic');
const { ProviderError } = require('../src/providers/errors');

function makeContext(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-phase4-'));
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
  const log = createLogger('error');
  const db = openDatabase(config);
  const qualityCalls = [];
  const cheapCalls = [];
  const quality = {
    async generate(prompt) {
      qualityCalls.push(prompt);
      return 'Quality reply.';
    }
  };
  const cheap = overrides.cheap || {
    async generate(prompt) {
      cheapCalls.push(prompt);
      return 'Something big just happened.';
    }
  };
  const brain = createBrain({
    config,
    db,
    log,
    provider: quality,
    cheapProvider: overrides.useRealCheapProvider ? undefined : cheap
  });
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

function seedActivity(db, now, count = 2) {
  const insert = db.prepare(`
    INSERT INTO snapshots (event_id, event_type, user_id, payload_json, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (let i = 0; i < count; i++) {
    insert.run(`act-${i}`, i % 2 === 0 ? 'gacha' : 'donation', 'u1', JSON.stringify({ n: i }), now - 5000 + i * 1000);
  }
}

test('proactive stays disabled by default', async () => {
  const ctx = makeContext({ env: { PROACTIVE_ENABLED: '' } });
  const port = await ctx.listen();
  try {
    seedActivity(ctx.db, Date.now());
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p4-off', user: { id: 'u1', name: 'u1' }, message: 'hi'
    });
    assert.equal(res.body.mode, 'none');
    assert.equal(ctx.cheapCalls.length, 0);
  } finally {
    await ctx.close();
  }
});

test('activity snapshot triggers a cheap-provider proactive reply with core lore', async () => {
  const ctx = makeContext();
  const now = Date.now();
  seedActivity(ctx.db, now, 2);
  ctx.db.prepare('INSERT INTO lore_core (key, content, sort_order, updated_at) VALUES (?, ?, 0, ?)')
    .run('core_1', 'Stay calm and brief.', now);
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p4-active', user: { id: 'u1', name: 'u1' }, message: 'chat continues'
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.mode, 'proactive');
    assert.equal(res.body.reply, 'Something big just happened.');
    assert.deepEqual(res.body.overlay, []);
    assert.equal(res.body.meta.source, 'provider');
    assert.ok(res.body.meta.activity.events >= 2);
    assert.equal(ctx.cheapCalls.length, 1);
    assert.equal(ctx.qualityCalls.length, 0);
    assert.ok(ctx.cheapCalls[0].system.includes('Stay calm and brief.'));
    assert.ok(ctx.cheapCalls[0].system.includes('OBSERVED STREAM ACTIVITY'));
    assert.ok(ctx.cheapCalls[0].system.includes('event gacha by u1'));
  } finally {
    await ctx.close();
  }
});

test('low activity stays quiet and idle threshold / rules.idle_threshold_ms gate replies', async () => {
  const quiet = makeContext();
  const qPort = await quiet.listen();
  try {
    const res = await request(qPort, 'POST', '/events', {
      type: 'chat', eventId: 'p4-quiet', user: { id: 'u1', name: 'u1' }, message: 'hi'
    });
    assert.equal(res.body.mode, 'none');
    assert.equal(quiet.cheapCalls.length, 0);
  } finally {
    await quiet.close();
  }

  const idle = makeContext({ proactive: { minActivityEvents: 1, idleThresholdMs: 5000 } });
  const now = Date.now();
  seedActivity(idle.db, now - 10000, 1); // windowed activity ~15s old, within the 120s window
  const iPort = await idle.listen();
  try {
    const blocked = await idle.brain.handle({
      eventId: 'p4-idle', type: 'chat', user: { id: 'u1', name: 'u1' },
      message: 'stale activity', timestamp: now, duplicate: false
    });
    assert.equal(blocked.mode, 'none');
    assert.equal(blocked.meta.skipped, 'idle');
    assert.equal(idle.cheapCalls.length, 0);

    // Editable DB rule overrides the idle threshold.
    idle.db.prepare(`
      INSERT INTO rules (name, mode, config_json, enabled, updated_at)
      VALUES ('idle_threshold_ms', 'proactive', ?, 1, ?)
    `).run(JSON.stringify({ ms: 30000 }), now);
    const allowed = await idle.brain.handle({
      eventId: 'p4-idle-ok', type: 'chat', user: { id: 'u1', name: 'u1' },
      message: 'stale activity', timestamp: now, duplicate: false
    });
    assert.equal(allowed.mode, 'proactive');
    assert.equal(idle.cheapCalls.length, 1);
  } finally {
    await idle.close();
  }
});

test('proactive cooldown prevents bursts across activity events', async () => {
  const ctx = makeContext({ proactive: { cooldownMs: 60000 } });
  seedActivity(ctx.db, Date.now(), 2);
  const port = await ctx.listen();
  try {
    const first = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p4-cd-1', user: { id: 'u1', name: 'u1' }, message: 'hi'
    });
    assert.equal(first.body.mode, 'proactive');
    const second = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p4-cd-2', user: { id: 'u1', name: 'u1' }, message: 'hi again'
    });
    assert.equal(second.body.mode, 'none');
    assert.equal(second.body.meta.skipped, 'proactive_cooldown');
    assert.equal(ctx.cheapCalls.length, 1);
  } finally {
    await ctx.close();
  }
});

test('reactive and greeting replies take priority over proactive', async () => {
  const ctx = makeContext({ env: { GREETING_ENABLED: 'true' } });
  seedActivity(ctx.db, Date.now(), 2);
  const port = await ctx.listen();
  try {
    const greeted = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p4-prio-greet', user: { id: 'fresh', name: 'Fresh' }, message: 'hi'
    });
    assert.equal(greeted.body.mode, 'greeting');
    assert.equal(ctx.cheapCalls.length, 0);

    const reactive = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p4-prio-react', user: { id: 'u2', name: 'u2' }, message: 'Astra, hello'
    });
    assert.equal(reactive.body.mode, 'reactive');
    assert.equal(ctx.cheapCalls.length, 0);
  } finally {
    await ctx.close();
  }
});

test('proactive reply state makes success idempotent and failure retryable', async () => {
  let calls = 0;
  const flaky = {
    async generate() {
      calls++;
      if (calls === 1) throw new ProviderError(429, 'provider_rate_limited', 'limited');
      return 'Proactive after retry.';
    }
  };
  const ctx = makeContext({ cheap: flaky });
  seedActivity(ctx.db, Date.now(), 2);
  const port = await ctx.listen();
  const payload = { type: 'chat', eventId: 'p4-retry', user: { id: 'u1', name: 'u1' }, message: 'hi' };
  try {
    const first = await request(port, 'POST', '/events', payload);
    assert.equal(first.statusCode, 429);
    assert.equal(ctx.db.prepare('SELECT reply_state FROM chat_history WHERE event_id = ?').get('p4-retry').reply_state, 'failed');

    const retry = await request(port, 'POST', '/events', payload);
    assert.equal(retry.statusCode, 200);
    assert.equal(retry.body.mode, 'proactive');
    assert.equal(retry.body.reply, 'Proactive after retry.');
    assert.equal(calls, 2);

    const duplicate = await request(port, 'POST', '/events', payload);
    assert.equal(duplicate.body.meta.skipped, 'already_replied');
    assert.equal(calls, 2);
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM chat_history').get().c), 1);
  } finally {
    await ctx.close();
  }
});

test('domestic adapter sends structured requests and maps provider errors', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return {
      status: 200,
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'Cheap reply.' } }] })
    };
  };
  try {
    const ctx = makeContext({
      useRealCheapProvider: true,
      proactive: { cooldownMs: 0 },
      env: {
        DOMESTIC_API_KEY: 'cheap-key',
        DOMESTIC_BASE_URL: 'https://cheap.local/v1/chat/completions',
        DOMESTIC_MODEL: 'cheap-model'
      }
    });
    seedActivity(ctx.db, Date.now(), 2);
    const port = await ctx.listen();
    try {
      const res = await request(port, 'POST', '/events', {
        type: 'chat', eventId: 'p4-dom-1', user: { id: 'u1', name: 'u1' }, message: 'hi'
      });
      assert.equal(res.body.mode, 'proactive');
      assert.equal(res.body.reply, 'Cheap reply.');
      assert.equal(requests.length, 1);
      assert.equal(requests[0].url, 'https://cheap.local/v1/chat/completions');
      assert.equal(requests[0].options.headers.Authorization, 'Bearer cheap-key');
      const sent = JSON.parse(requests[0].options.body);
      assert.equal(sent.model, 'cheap-model');
      assert.equal(sent.max_tokens, ctx.config.proactive.maxTokens);

      globalThis.fetch = async () => ({ status: 429, ok: false, json: async () => ({}) });
      const limited = await request(port, 'POST', '/events', {
        type: 'chat', eventId: 'p4-dom-2', user: { id: 'u1', name: 'u1' }, message: 'hi'
      });
      assert.equal(limited.statusCode, 429);
      assert.equal(limited.body.error.code, 'provider_rate_limited');

      globalThis.fetch = async () => ({ status: 500, ok: false, json: async () => ({}) });
      const failed = await request(port, 'POST', '/events', {
        type: 'chat', eventId: 'p4-dom-3', user: { id: 'u1', name: 'u1' }, message: 'hi'
      });
      assert.equal(failed.statusCode, 502);
      assert.equal(failed.body.error.code, 'provider_error');
    } finally {
      await ctx.close();
    }
  } finally {
    globalThis.fetch = originalFetch;
  }

  const cfg = loadConfig({
    cwd: os.tmpdir(),
    env: { DOMESTIC_API_KEY: '', DOMESTIC_BASE_URL: '', DOMESTIC_MODEL: '' },
    envFile: path.join(os.tmpdir(), 'missing.env')
  });
  const provider = createDomesticProvider(cfg);
  await assert.rejects(() => provider.generate({ system: 's', user: 'u', maxTokens: 10 }), (err) => {
    assert.equal(err.statusCode, 503);
    assert.equal(err.code, 'provider_unavailable');
    return true;
  });
});
