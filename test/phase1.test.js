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
const { hasTrigger } = require('../src/core/conversation');
const { createServer } = require('../src/index');
const { createLogger } = require('../src/utils/logger');
const { createGroqProvider } = require('../src/providers/groq');
const { shapeReply } = require('../src/expression/text');

function makeContext(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-phase1-'));
  const env = Object.assign({ DB_PATH: path.join(tmpDir, 'test.db'), BACKEND_TOKEN: '' }, overrides.env);
  const config = loadConfig({ cwd: tmpDir, env, envFile: path.join(tmpDir, '.env') });
  const log = createLogger('error');
  const db = openDatabase(config);
  const calls = [];
  const provider = overrides.provider || {
    async generate(prompt) {
      calls.push(prompt);
      return overrides.reply !== undefined ? overrides.reply : 'Hello there.';
    }
  };
  const brain = overrides.brain ||
    createBrain(overrides.useRealProvider ? { config, db, log } : { config, db, log, provider });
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

function seedLore(db, { triggers = ['Astra'], core = [], knowledge = [] } = {}) {
  const now = Date.now();
  db.prepare(`
    INSERT OR REPLACE INTO rules (name, mode, config_json, enabled, updated_at)
    VALUES ('trigger_names', 'reactive', ?, 1, ?)
  `).run(JSON.stringify({ names: triggers }), now);
  const insertCore = db.prepare('INSERT INTO lore_core (key, content, sort_order, updated_at) VALUES (?, ?, ?, ?)');
  for (const [i, content] of core.entries()) insertCore.run(`core_${i}`, content, i, now);
  const insertKnowledge = db.prepare(`
    INSERT INTO lore_knowledge (category, key, content, keywords_json, sort_order, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const [i, item] of knowledge.entries()) {
    insertKnowledge.run(item.category, `k_${i}`, item.content, JSON.stringify(item.keywords), i, now);
  }
}

test('hasTrigger is case-insensitive and respects name boundaries', () => {
  assert.equal(hasTrigger('Astra, hello!', ['Astra']), true);
  assert.equal(hasTrigger('boleh tolong astra?', ['Astra']), true);
  assert.equal(hasTrigger('digosongin astra lagi', ['Astra']), true);
  assert.equal(hasTrigger('astral projection', ['Astra']), false);
  assert.equal(hasTrigger('hello', ['Astra']), false);
  assert.equal(hasTrigger('hello', []), false);
});

test('reactive mode replies only when a configured trigger name is called', async () => {
  const ctx = makeContext({ reply: 'Hi there.' });
  seedLore(ctx.db, { triggers: ['Astra'], core: ['Speak briefly.'] });
  const port = await ctx.listen();
  try {
    const ignored = await request(port, 'POST', '/events', { type: 'chat', eventId: 'p1-1', message: 'hello everyone' });
    assert.equal(ignored.statusCode, 200);
    assert.equal(ignored.body.mode, 'none');
    assert.equal(ctx.calls.length, 0);

    const triggered = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p1-2', user: { id: 'u1', name: 'viewer' }, message: 'Astra, how are you?'
    });
    assert.equal(triggered.statusCode, 200);
    assert.equal(triggered.body.mode, 'reactive');
    assert.equal(triggered.body.reply, 'Hi there.');
    assert.deepEqual(triggered.body.overlay, []);
    assert.equal(ctx.calls.length, 1);
    assert.ok(ctx.calls[0].system.includes('Speak briefly.'));
    assert.ok(ctx.calls[0].system.includes('Viewer context: new viewer'));
    assert.ok(ctx.calls[0].user.includes('Astra, how are you?'));
  } finally {
    await ctx.close();
  }
});

test('two-tier lore selects core always and Tier-2 knowledge by keyword', async () => {
  const ctx = makeContext({ env: { REACTIVE_COOLDOWN_MS: '0' }, reply: 'Noted.' });
  seedLore(ctx.db, {
    triggers: ['Astra'],
    core: ['Always stay calm.'],
    knowledge: [
      { category: 'systems', content: 'Gacha spends points for items.', keywords: ['gacha', 'point'] },
      { category: 'terms', content: 'Gosong means empty-handed.', keywords: ['gosong'] },
      { category: 'details', content: 'Likes rain.', keywords: ['rain'] }
    ]
  });
  const port = await ctx.listen();
  try {
    await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p1-lore-1', user: { id: 'u2', name: 'viewer' }, message: 'Astra, gosongin lagi'
    });
    const system = ctx.calls[0].system;
    assert.ok(system.includes('Always stay calm.'));
    assert.ok(system.includes('Gosong means empty-handed.'));
    assert.ok(!system.includes('Gacha spends points for items.'));
    assert.ok(!system.includes('Likes rain.'));
  } finally {
    await ctx.close();
  }
});

test('user-status shielding hides internal labels and curated responses override provider', async () => {
  const ctx = makeContext({ env: { REACTIVE_COOLDOWN_MS: '0' }, reply: 'Provider reply.' });
  seedLore(ctx.db, { triggers: ['Astra'] });
  const now = Date.now();
  ctx.db.prepare(`
    INSERT INTO users (user_id, username, status, first_seen, last_active, message_count)
    VALUES ('vip', 'vip', 'donor', ?, ?, 4)
  `).run(now, now);
  ctx.db.prepare(`
    INSERT INTO responses_unique (user_id, trigger, response, updated_at)
    VALUES ('vip', 'special wave', 'Welcome back, friend.', ?)
  `).run(now);
  const port = await ctx.listen();
  try {
    const curated = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p1-user-1', user: { id: 'vip', name: 'vip' }, message: 'Astra, special wave'
    });
    assert.equal(curated.body.mode, 'reactive');
    assert.equal(curated.body.reply, 'Welcome back, friend.');
    assert.equal(curated.body.meta.source, 'curated');
    assert.equal(ctx.calls.length, 0);

    const normal = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p1-user-2', user: { id: 'vip', name: 'vip' }, message: 'Astra, hello'
    });
    assert.equal(normal.body.reply, 'Provider reply.');
    assert.equal(ctx.calls.length, 1);
    assert.ok(!ctx.calls[0].system.includes('donor'));
    assert.ok(ctx.calls[0].system.includes('Viewer context: returning viewer (messages seen: 6).'));
  } finally {
    await ctx.close();
  }
});

test('reply text is cleaned of emoji and capped at the configured chat limit', async () => {
  const ctx = makeContext({ env: { REACTIVE_COOLDOWN_MS: '0' }, reply: 'Hi \u{1F600} ' + 'word '.repeat(80) });
  seedLore(ctx.db, { triggers: ['Astra'] });
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p1-text-1', user: { id: 'u3', name: 'viewer' }, message: 'Astra!'
    });
    assert.equal(res.body.mode, 'reactive');
    assert.ok(res.body.reply.length <= ctx.config.chat.maxChars);
    assert.ok(!/[\p{Extended_Pictographic}]/u.test(res.body.reply));
    assert.equal(shapeReply('1\uFE0F\u20E3 ready', ctx.config), '1 ready');
    assert.equal(shapeReply(' \u{1F600}\u200D ', ctx.config), null);
  } finally {
    await ctx.close();
  }
});

test('cooldown and duplicate eventIds do not trigger extra provider calls', async () => {
  const ctx = makeContext({ env: { REACTIVE_COOLDOWN_MS: '5000' }, reply: 'Once.' });
  seedLore(ctx.db, { triggers: ['Astra'] });
  const port = await ctx.listen();
  try {
    const payload = { type: 'chat', eventId: 'p1-dup', user: { id: 'u4', name: 'viewer' }, message: 'Astra, hi' };
    const first = await request(port, 'POST', '/events', payload);
    const duplicate = await request(port, 'POST', '/events', payload);
    assert.equal(first.body.mode, 'reactive');
    assert.equal(duplicate.body.duplicate, true);
    assert.equal(duplicate.body.mode, 'none');
    assert.equal(ctx.calls.length, 1);

    const burst = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p1-burst', user: { id: 'u4', name: 'viewer' }, message: 'Astra again'
    });
    assert.equal(burst.body.mode, 'none');
    assert.equal(burst.body.meta.skipped, 'cooldown');
    assert.equal(ctx.calls.length, 1);
  } finally {
    await ctx.close();
  }
});

test('cooldown is claimed before the provider await under concurrent handles', async () => {
  let calls = 0;
  const slowProvider = {
    async generate() {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 100));
      return 'One reply.';
    }
  };
  const ctx = makeContext({ env: { REACTIVE_COOLDOWN_MS: '5000' }, provider: slowProvider });
  seedLore(ctx.db, { triggers: ['Astra'] });
  const port = await ctx.listen();
  try {
    const results = await Promise.all([1, 2, 3].map((i) => request(port, 'POST', '/events', {
      type: 'chat',
      eventId: `concurrent-${i}`,
      user: { id: 'u-conc', name: 'viewer' },
      message: 'Astra, hi'
    })));
    assert.equal(calls, 1);
    assert.equal(results.filter((r) => r.body.mode === 'reactive').length, 1);
    assert.equal(results.filter((r) => r.body.mode === 'none' && r.body.meta.skipped === 'cooldown').length, 2);
  } finally {
    await ctx.close();
  }
});

test('Groq adapter sends structured request and maps provider errors', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return {
      status: 200,
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'From Groq.' } }] })
    };
  };
  try {
    const ctx = makeContext({
      env: { GROQ_API_KEY: 'test-key', GROQ_MODEL: 'test-model', REACTIVE_COOLDOWN_MS: '0' },
      useRealProvider: true
    });
    seedLore(ctx.db, { triggers: ['Astra'] });
    const port = await ctx.listen();
    try {
      const res = await request(port, 'POST', '/events', {
        type: 'chat', eventId: 'p1-groq-1', user: { id: 'u5', name: 'viewer' }, message: 'Astra, hi'
      });
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.reply, 'From Groq.');
      assert.equal(requests.length, 1);
      assert.equal(requests[0].options.headers.Authorization, 'Bearer test-key');
      const sent = JSON.parse(requests[0].options.body);
      assert.equal(sent.model, 'test-model');
      assert.equal(sent.max_tokens, ctx.config.reactive.maxTokens);
      assert.equal(sent.messages.length, 2);

      globalThis.fetch = async () => ({ status: 429, ok: false, json: async () => ({}) });
      const limited = await request(port, 'POST', '/events', {
        type: 'chat', eventId: 'p1-groq-2', user: { id: 'u5', name: 'viewer' }, message: 'Astra, hi'
      });
      assert.equal(limited.statusCode, 429);
      assert.equal(limited.body.error.code, 'provider_rate_limited');

      globalThis.fetch = async () => ({ status: 500, ok: false, json: async () => ({}) });
      const failed = await request(port, 'POST', '/events', {
        type: 'chat', eventId: 'p1-groq-3', user: { id: 'u5', name: 'viewer' }, message: 'Astra, hi'
      });
      assert.equal(failed.statusCode, 502);
      assert.equal(failed.body.error.code, 'provider_error');
    } finally {
      await ctx.close();
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('unconfigured Groq credentials return 503 provider_unavailable', async () => {
  const ctx = makeContext({ env: { REACTIVE_COOLDOWN_MS: '0' }, useRealProvider: true });
  seedLore(ctx.db, { triggers: ['Astra'] });
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p1-unconfigured', user: { id: 'u6', name: 'viewer' }, message: 'Astra, hi'
    });
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error.code, 'provider_unavailable');
  } finally {
    await ctx.close();
  }
});

test('Groq adapter validates missing model/key without network access', async () => {
  const cfg = loadConfig({ cwd: os.tmpdir(), env: { GROQ_API_KEY: '', GROQ_MODEL: '' }, envFile: path.join(os.tmpdir(), 'missing.env') });
  const provider = createGroqProvider(cfg);
  await assert.rejects(() => provider.generate({ system: 's', user: 'u', maxTokens: 10 }), (err) => {
    assert.equal(err.statusCode, 503);
    assert.equal(err.code, 'provider_unavailable');
    return true;
  });
});
