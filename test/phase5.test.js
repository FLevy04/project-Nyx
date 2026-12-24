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

function makeContext(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-phase5-'));
  const env = Object.assign({
    DB_PATH: path.join(tmpDir, 'test.db'),
    BACKEND_TOKEN: '',
    TRIGGER_NAMES: 'Astra',
    REACTIVE_COOLDOWN_MS: '0',
    GREETING_ENABLED: 'false',
    PROACTIVE_ENABLED: 'false',
    OVERLAY_ENABLED: 'true'
  }, overrides.env);
  const config = loadConfig({ cwd: tmpDir, env, envFile: path.join(tmpDir, '.env') });
  if (overrides.overlay) Object.assign(config.overlay, overrides.overlay);
  if (overrides.proactive) Object.assign(config.proactive, overrides.proactive);
  const log = createLogger('error');
  const db = openDatabase(config);
  const calls = [];
  const brain = createBrain({
    config,
    db,
    log,
    provider: {
      async generate() {
        calls.push(1);
        return 'Reply from provider.';
      }
    },
    cheapProvider: {
      async generate() {
        calls.push(1);
        return 'Proactive from provider.';
      }
    }
  });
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

function seedExpression(db, name, condition, style, enabled = 1) {
  db.prepare(`
    INSERT INTO expressions (name, trigger_condition, visual_style, enabled, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(name, condition, style, enabled, Date.now());
}

test('overlay stays empty when disabled', async () => {
  const ctx = makeContext({ env: { OVERLAY_ENABLED: '' } });
  seedExpression(ctx.db, 'wave', 'always', 'style/wave');
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p5-off', user: { id: 'u1', name: 'u1' }, message: 'Astra, hi'
    });
    assert.equal(res.body.mode, 'reactive');
    assert.deepEqual(res.body.overlay, []);
  } finally {
    await ctx.close();
  }
});

test('provider reactive reply emits typing toggle around the matched expression', async () => {
  const ctx = makeContext({ overlay: { durationMs: 1500, target: 'vtube' } });
  seedExpression(ctx.db, 'cheer', 'mode:reactive', 'style/cheer');
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p5-reactive', user: { id: 'u1', name: 'u1' }, message: 'Astra, hello'
    });
    assert.equal(res.body.mode, 'reactive');
    assert.deepEqual(res.body.overlay, [
      { type: 'typing', active: true, target: 'vtube' },
      { type: 'expression', name: 'cheer', style: 'style/cheer', target: 'vtube', durationMs: 1500 },
      { type: 'typing', active: false, target: 'vtube' }
    ]);
  } finally {
    await ctx.close();
  }
});

test('procedural greeting emits an expression without a typing toggle', async () => {
  const ctx = makeContext({ env: { GREETING_ENABLED: 'true' } });
  seedExpression(ctx.db, 'hello', 'source:procedural', 'style/hello');
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p5-greet', user: { id: 'new1', name: 'NewViewer' }, message: 'hi'
    });
    assert.equal(res.body.mode, 'greeting');
    assert.deepEqual(res.body.overlay, [
      { type: 'expression', name: 'hello', style: 'style/hello', target: 'overlay', durationMs: 2000 }
    ]);
  } finally {
    await ctx.close();
  }
});

test('most specific rule wins, disabled rules are ignored, and maxExpressions caps output', async () => {
  const ctx = makeContext({
    env: { PROACTIVE_ENABLED: 'true' },
    overlay: { maxExpressions: 1 },
    proactive: { cooldownMs: 0, minActivityEvents: 1 }
  });
  const now = Date.now();
  ctx.db.prepare(`
    INSERT INTO snapshots (event_id, event_type, user_id, payload_json, created_at)
    VALUES ('p5-seed', 'gacha', 'u1', '{"outcome":"lost"}', ?)
  `).run(now - 5000);
  seedExpression(ctx.db, 'generic', 'mode:proactive', 'style/generic');
  seedExpression(ctx.db, 'specific', 'mode:proactive,keyword:gacha', 'style/specific');
  seedExpression(ctx.db, 'disabled', 'always', 'style/disabled', 0);
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p5-specific', user: { id: 'u1', name: 'u1' }, message: 'chatting'
    });
    assert.equal(res.body.mode, 'proactive');
    const expressions = res.body.overlay.filter((c) => c.type === 'expression');
    assert.equal(expressions.length, 1);
    assert.equal(expressions[0].name, 'specific');
    assert.equal(expressions[0].style, 'style/specific');
    assert.equal(res.body.overlay[0].active, true);
    assert.equal(res.body.overlay[res.body.overlay.length - 1].active, false);
  } finally {
    await ctx.close();
  }
});

test('silent events produce no overlay even with an always rule', async () => {
  const ctx = makeContext();
  seedExpression(ctx.db, 'always-on', 'always', 'style/idle');
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p5-silent', user: { id: 'u1', name: 'u1' }, message: 'just chatting'
    });
    assert.equal(res.body.mode, 'none');
    assert.deepEqual(res.body.overlay, []);
  } finally {
    await ctx.close();
  }
});

test('overlay config validates target and maxExpressions', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-p5-cfg-'));
  try {
    const cfg = loadConfig({ cwd: tmpDir, env: {}, envFile: path.join(tmpDir, '.env') });
    assert.equal(cfg.overlay.enabled, false);

    const badTarget = Object.assign({}, cfg, { overlay: Object.assign({}, cfg.overlay, { target: '  ' }) });
    assert.throws(() => validate(badTarget), /Invalid overlay.target/);
    const badMax = Object.assign({}, cfg, { overlay: Object.assign({}, cfg.overlay, { maxExpressions: 99 }) });
    assert.throws(() => validate(badMax), /Invalid overlay.maxExpressions/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
