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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-phase3-'));
  const env = Object.assign({
    DB_PATH: path.join(tmpDir, 'test.db'),
    BACKEND_TOKEN: '',
    TRIGGER_NAMES: 'Astra',
    REACTIVE_COOLDOWN_MS: '0',
    GREETING_ENABLED: 'true'
  }, overrides.env);
  const config = loadConfig({ cwd: tmpDir, env, envFile: path.join(tmpDir, '.env') });
  if (config.greeting && overrides.greeting) Object.assign(config.greeting, overrides.greeting);
  const log = createLogger('error');
  const db = openDatabase(config);
  const calls = [];
  const provider = overrides.provider || {
    async generate(prompt) {
      calls.push(prompt);
      return 'Loyal greeting from provider.';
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

test('new viewer gets a procedural greeting once, with no provider call', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  try {
    const first = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'g3-new-1', user: { id: 'new1', name: 'NewViewer' }, message: 'hi'
    });
    assert.equal(first.statusCode, 200);
    assert.equal(first.body.mode, 'greeting');
    assert.equal(first.body.meta.source, 'procedural');
    assert.equal(first.body.meta.greetingType, 'new_viewer');
    assert.equal(first.body.reply, 'Welcome, NewViewer!');
    assert.equal(ctx.calls.length, 0);

    const second = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'g3-new-2', user: { id: 'new1', name: 'NewViewer' }, message: 'another message'
    });
    assert.equal(second.body.mode, 'none');
    assert.equal(ctx.calls.length, 0);
  } finally {
    await ctx.close();
  }
});

test('loyal user gets one quality-provider greeting with shielded status', async () => {
  const ctx = makeContext();
  const now = Date.now();
  ctx.db.prepare(`
    INSERT INTO users (user_id, username, status, first_seen, last_active, message_count)
    VALUES ('vip', 'vip', 'loyal', ?, ?, 4)
  `).run(now, now);
  ctx.db.prepare('INSERT INTO lore_core (key, content, sort_order, updated_at) VALUES (?, ?, 0, ?)')
    .run('core_1', 'Speak warmly.', now);
  const port = await ctx.listen();
  try {
    const first = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'g3-loyal-1', user: { id: 'vip', name: 'vip' }, message: 'back again'
    });
    assert.equal(first.body.mode, 'greeting');
    assert.equal(first.body.meta.source, 'provider');
    assert.equal(first.body.meta.greetingType, 'loyal');
    assert.equal(first.body.reply, 'Loyal greeting from provider.');
    assert.equal(ctx.calls.length, 1);
    assert.ok(ctx.calls[0].system.includes('Speak warmly.'));
    assert.ok(ctx.calls[0].system.includes('Viewer context: returning viewer (messages seen: 5).'));
    assert.ok(!ctx.calls[0].system.includes('status: loyal'));

    const second = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'g3-loyal-2', user: { id: 'vip', name: 'vip' }, message: 'still here'
    });
    assert.equal(second.body.mode, 'none');
    assert.equal(ctx.calls.length, 1);
  } finally {
    await ctx.close();
  }
});

test('reactive name trigger takes priority over greeting', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'g3-priority', user: { id: 'new2', name: 'NewViewer' }, message: 'Astra, hello!'
    });
    assert.equal(res.body.mode, 'reactive');
    assert.equal(ctx.calls.length, 1);
    assert.ok(ctx.calls[0].user.includes('Astra, hello!'));
  } finally {
    await ctx.close();
  }
});

test('greeting text is shaped for clean chat and the 200-char limit', async () => {
  const ctx = makeContext({ greeting: {
    newViewerTemplates: ['Hi \u{1F600} {username}, welcome to the stream! ' + 'x'.repeat(300)]
  } });
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'g3-clean', user: { id: 'u-clean', name: 'A'.repeat(100) },
      message: 'hello'
    });
    assert.equal(res.body.mode, 'greeting');
    assert.ok(res.body.reply.length <= ctx.config.chat.maxChars);
    assert.ok(!/[\p{Extended_Pictographic}]/u.test(res.body.reply));
    assert.ok(res.body.reply.includes('A'.repeat(40)));
  } finally {
    await ctx.close();
  }
});

test('failed loyal greeting is retryable and successful greeting is idempotent', async () => {
  let calls = 0;
  const flaky = {
    async generate() {
      calls++;
      if (calls === 1) throw new ProviderError(429, 'provider_rate_limited', 'limited');
      return 'Welcome back, friend.';
    }
  };
  const ctx = makeContext({ provider: flaky, greeting: { cooldownMs: 60000 } });
  const now = Date.now();
  ctx.db.prepare(`
    INSERT INTO users (user_id, username, status, first_seen, last_active, message_count)
    VALUES ('vip2', 'vip2', 'loyal', ?, ?, 9)
  `).run(now, now);
  const port = await ctx.listen();
  const payload = { type: 'chat', eventId: 'g3-retry', user: { id: 'vip2', name: 'vip2' }, message: 'hi' };
  try {
    const first = await request(port, 'POST', '/events', payload);
    assert.equal(first.statusCode, 429);
    assert.equal(ctx.db.prepare('SELECT reply_state FROM chat_history WHERE event_id = ?').get('g3-retry').reply_state, 'failed');

    const retry = await request(port, 'POST', '/events', payload);
    assert.equal(retry.statusCode, 200);
    assert.equal(retry.body.mode, 'greeting');
    assert.equal(retry.body.reply, 'Welcome back, friend.');
    assert.equal(calls, 2);

    const duplicate = await request(port, 'POST', '/events', payload);
    assert.equal(duplicate.body.meta.skipped, 'already_replied');
    assert.equal(calls, 2);
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM chat_history').get().c), 1);
  } finally {
    await ctx.close();
  }
});

test('greeting cooldown prevents greeting multiple new viewers in quick succession', async () => {
  const ctx = makeContext({ greeting: { cooldownMs: 60000 } });
  const port = await ctx.listen();
  try {
    const first = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'g3-cd-1', user: { id: 'n1', name: 'n1' }, message: 'hi'
    });
    assert.equal(first.body.mode, 'greeting');
    const second = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'g3-cd-2', user: { id: 'n2', name: 'n2' }, message: 'hello'
    });
    assert.equal(second.body.mode, 'none');
    assert.equal(second.body.meta.skipped, 'greeting_cooldown');
  } finally {
    await ctx.close();
  }
});

test('editable rules.greeting_templates overrides defaults', async () => {
  const ctx = makeContext();
  const now = Date.now();
  ctx.db.prepare(`
    INSERT INTO rules (name, mode, config_json, enabled, updated_at)
    VALUES ('greeting_templates', 'greeting', ?, 1, ?)
  `).run(JSON.stringify({ newViewerTemplates: ['Hey {username}, welcome back!'] }), now);
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'g3-rule', user: { id: 'n3', name: 'Friend' }, message: 'yo'
    });
    assert.equal(res.body.mode, 'greeting');
    assert.equal(res.body.reply, 'Hey Friend, welcome back!');
    assert.equal(ctx.calls.length, 0);
  } finally {
    await ctx.close();
  }
});

test('greeting mode stays disabled by default', async () => {
  const ctx = makeContext({ env: { GREETING_ENABLED: '' } });
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'g3-off', user: { id: 'n4', name: 'n4' }, message: 'hi'
    });
    assert.equal(res.body.mode, 'none');
    assert.equal(ctx.calls.length, 0);
  } finally {
    await ctx.close();
  }
});
