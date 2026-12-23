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

const OUTCOME = 'Maaf kamu belum beruntung, gacha kamu sebesar 1000 point hangus';

function makeContext(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-scenario-'));
  const env = Object.assign({
    DB_PATH: path.join(tmpDir, 'test.db'),
    BACKEND_TOKEN: '',
    TRIGGER_NAMES: 'Astra',
    REACTIVE_COOLDOWN_MS: '0'
  }, overrides.env);
  const config = loadConfig({ cwd: tmpDir, env, envFile: path.join(tmpDir, '.env') });
  if (overrides.snapshot) Object.assign(config.snapshot, overrides.snapshot);
  const log = createLogger('error');
  const db = openDatabase(config);
  const calls = [];
  const provider = {
    async generate(prompt) {
      calls.push(prompt);
      return 'A short grounded reply.';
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

function insertChat(db, eventId, userId, username, message, createdAt, replyState = 'none', replyText = null) {
  db.prepare(`
    INSERT INTO chat_history
      (event_id, user_id, username, message, created_at, reply_state, reply_text)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(eventId, userId, username, message, createdAt, replyState, replyText);
}

function seedBusyChat(db, now, withReply = true) {
  insertChat(
    db, 'sc-gacha', 'user1', 'user1', '!gacha 1000', now - 9000,
    withReply ? 'replied' : 'none', withReply ? OUTCOME : null
  );
  if (!withReply) {
    insertChat(db, 'sc-bot', 'bot', 'bot', OUTCOME, now - 8000);
  }
  for (let i = 0; i < 40; i++) {
    insertChat(db, `sc-spam-${i}`, 'spammer', 'spammer', `spam-${i} unrelated message`, now - 8000 + i * 10);
  }
}

test('Test A: plain chat lines carry the gacha command and outcome in order', async () => {
  const ctx = makeContext();
  const now = Date.now();
  insertChat(ctx.db, 'a-gacha', 'user1', 'user1', '!gacha 1000', now - 9000);
  insertChat(ctx.db, 'a-bot', 'bot', 'bot', OUTCOME, now - 8000);
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'a-complaint', user: { id: 'user1', name: 'user1' },
      message: 'Astra, kenapa hanguss!!'
    });
    assert.equal(res.body.mode, 'reactive');
    const system = ctx.calls[0].system;
    const iGacha = system.indexOf('chat user1: !gacha 1000');
    const iOutcome = system.indexOf(`chat bot: ${OUTCOME}`);
    assert.ok(iGacha >= 0);
    assert.ok(iOutcome >= 0);
    assert.ok(iGacha < iOutcome);
  } finally {
    await ctx.close();
  }
});

test('Test B: the persona own previous reply follows its chat line', async () => {
  const ctx = makeContext();
  const now = Date.now();
  insertChat(ctx.db, 'b-gacha', 'user1', 'user1', '!gacha 1000', now - 8000, 'replied', OUTCOME);
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'b-complaint', user: { id: 'user1', name: 'user1' },
      message: 'Astra, kenapa hanguss!!'
    });
    assert.equal(res.body.mode, 'reactive');
    const system = ctx.calls[0].system;
    assert.ok(system.includes(`bot: ${OUTCOME}`));
    const lines = system.split('\n');
    const idx = lines.indexOf('- chat user1: !gacha 1000');
    assert.ok(idx >= 0);
    assert.equal(lines[idx + 1], `- bot: ${OUTCOME}`);
  } finally {
    await ctx.close();
  }
});

test('Test C: pinned user cause survives 40 messages of busy chat', async () => {
  const ctx = makeContext();
  const now = Date.now();
  seedBusyChat(ctx.db, now);
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'c-complaint', user: { id: 'user1', name: 'user1' },
      message: 'Astra, kenapa hanguss!!'
    });
    assert.equal(res.body.mode, 'reactive');
    assert.equal(res.body.meta.pinnedChat, 1);
    const system = ctx.calls[0].system;
    assert.ok(system.includes('chat user1: !gacha 1000'));
    assert.ok(system.includes(`bot: ${OUTCOME}`));
    assert.ok(!system.includes('spam-3 unrelated message'));
  } finally {
    await ctx.close();
  }
});

test('Test D: system prompt for the busy scenario stays bounded under 8000 chars', async () => {
  const ctx = makeContext();
  seedBusyChat(ctx.db, Date.now());
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'd-complaint', user: { id: 'user1', name: 'user1' },
      message: 'Astra, kenapa hanguss!!'
    });
    assert.equal(res.body.mode, 'reactive');
    assert.ok(ctx.calls[0].system.length < 8000);
  } finally {
    await ctx.close();
  }
});

test('Test E: reply line label is driven by snapshot.selfLabel', async () => {
  const ctx = makeContext({ snapshot: { selfLabel: 'astra' } });
  const now = Date.now();
  insertChat(ctx.db, 'e-gacha', 'user1', 'user1', '!gacha 1000', now - 8000, 'replied', OUTCOME);
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'e-complaint', user: { id: 'user1', name: 'user1' },
      message: 'Astra, kenapa hanguss!!'
    });
    assert.equal(res.body.mode, 'reactive');
    const system = ctx.calls[0].system;
    assert.ok(system.includes(`astra: ${OUTCOME}`));
    assert.ok(!system.includes(`bot: ${OUTCOME}`));
  } finally {
    await ctx.close();
  }
});
