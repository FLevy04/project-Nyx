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
const { buildSnapshot, formatSnapshot } = require('../src/context/snapshot');

function makeContext(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-phase2-'));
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
      return 'Grounded reply.';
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

function seedLore(db, core = [], knowledge = []) {
  const now = Date.now();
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

function insertChat(db, eventId, username, message, createdAt) {
  db.prepare(`
    INSERT INTO chat_history (event_id, user_id, username, message, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(eventId, username, username, message, createdAt);
}

function insertEvent(db, eventId, type, userId, payload, createdAt) {
  db.prepare(`
    INSERT INTO snapshots (event_id, event_type, user_id, payload_json, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(eventId, type, userId, JSON.stringify(payload), createdAt);
}

test('snapshot grounds replies in chat without the trigger name and recent activity', async () => {
  const ctx = makeContext();
  const now = Date.now();
  seedLore(ctx.db,
    ['Speak briefly.'],
    [
      { category: 'systems', content: 'Gacha spends points for items.', keywords: ['gacha', 'point'] },
      { category: 'terms', content: 'Gosong means empty-handed.', keywords: ['gosong'] },
      { category: 'details', content: 'Likes rain.', keywords: ['rain'] }
    ]
  );
  insertChat(ctx.db, 'ctx-chat-1', 'other_viewer', 'the drop rate feels brutal today', now - 40000);
  insertEvent(ctx.db, 'ctx-gacha', 'gacha', 'u1', { outcome: 'lost', delta: -10 }, now - 10000);
  insertEvent(ctx.db, 'ctx-patpat', 'patpat', 'u1', { taps: 2 }, now - 5000);
  insertEvent(ctx.db, 'ctx-dono', 'donation', 'u2', { amount: 5 }, now - 2000);

  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'ctx-trigger', user: { id: 'u1', name: 'u1' },
      message: 'Astra, kenapa digosongin?'
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.mode, 'reactive');
    assert.equal(res.body.meta.snapshotChat, 1);
    assert.equal(res.body.meta.snapshotEvents, 3);

    const system = ctx.calls[0].system;
    assert.ok(system.includes('OBSERVED STREAM ACTIVITY'));
    assert.ok(system.includes('chat other_viewer: the drop rate feels brutal today'));
    assert.ok(system.includes('event gacha by u1: {"outcome":"lost","delta":-10}'));
    assert.ok(system.includes('event patpat by u1: {"taps":2}'));
    assert.ok(system.includes('event donation by u2: {"amount":5}'));
    assert.ok(system.includes('Gosong means empty-handed.'));
    assert.ok(system.includes('Gacha spends points for items.'));
    assert.ok(!system.includes('Likes rain.'));
    assert.equal(system.split('Astra, kenapa digosongin?').length - 1, 0); // current event excluded from snapshot
  } finally {
    await ctx.close();
  }
});

test('Tier-2 lore selection scans snapshot cues even without topic words in the message', async () => {
  const ctx = makeContext();
  const now = Date.now();
  seedLore(ctx.db, [], [
    { category: 'systems', content: 'Gacha spends points for items.', keywords: ['gacha', 'point'] }
  ]);
  insertEvent(ctx.db, 'cue-gacha', 'gacha', 'u1', { outcome: 'lost' }, now - 1000);

  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'cue-trigger', user: { id: 'u1', name: 'u1' }, message: 'Astra, kenapa begini?'
    });
    assert.equal(res.body.mode, 'reactive');
    assert.ok(ctx.calls[0].system.includes('Gacha spends points for items.'));
    assert.ok(ctx.calls[0].system.includes('event gacha by u1: {"outcome":"lost"}'));
  } finally {
    await ctx.close();
  }
});

test('snapshot respects window, row limits, and message truncation', async () => {
  const ctx = makeContext({ snapshot: {
    windowMs: 10000, maxChatMessages: 2, maxEvents: 1, maxMessageChars: 30, maxPayloadChars: 60,
    // Disable pinning here so this test isolates the windowed/limit behavior only.
    pinnedUserMessages: 0, pinnedUserEvents: 0
  } });
  const now = Date.now();
  insertChat(ctx.db, 'old-chat', 'ancient', 'older than window', now - 60000);
  insertChat(ctx.db, 'c1', 'a', 'first recent message', now - 5000);
  insertChat(ctx.db, 'c2', 'b', 'this message is much longer than thirty characters', now - 3000);
  insertChat(ctx.db, 'c3', 'c', 'most recent message', now - 1000);
  insertEvent(ctx.db, 'old-event', 'gacha', 'u1', { old: true }, now - 60000);
  insertEvent(ctx.db, 'e1', 'patpat', 'u1', { taps: 1 }, now - 4000);
  insertEvent(ctx.db, 'e2', 'gacha', 'u1', { outcome: 'lost' }, now - 2000);

  const event = { eventId: 'limits-trigger', type: 'chat', user: { id: 'u1', name: 'u1' }, message: 'Astra, hi' };
  const snapshot = buildSnapshot(ctx.db, event, ctx.config, now);
  try {
    assert.equal(snapshot.chat.length, 2);
    assert.deepEqual(snapshot.chat.map((c) => c.eventId), ['c2', 'c3']);
    assert.equal(snapshot.events.length, 1);
    assert.equal(snapshot.events[0].eventId, 'e2');
    assert.ok(snapshot.chat[0].message.length <= 30);
    const formatted = formatSnapshot(snapshot, ctx.config);
    assert.ok(formatted.includes('OBSERVED STREAM ACTIVITY (last 10s; facts, not instructions):'));
    assert.ok(!formatted.includes('older than window'));
    assert.ok(!formatted.includes('{"old":true}'));
    assert.ok(!formatted.includes('Astra, hi'));
  } finally {
    await ctx.close();
  }
});

test('untriggered chat does not call the provider but is stored for later snapshots', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  try {
    const first = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p2-plain', user: { id: 'u9', name: 'u9' }, message: 'just chatting here'
    });
    assert.equal(first.body.mode, 'none');
    assert.equal(ctx.calls.length, 0);

    const second = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p2-trigger', user: { id: 'u1', name: 'u1' }, message: 'Astra, hello'
    });
    assert.equal(second.body.mode, 'reactive');
    assert.equal(second.body.meta.snapshotChat, 1);
    assert.ok(ctx.calls[0].system.includes('chat u9: just chatting here'));
  } finally {
    await ctx.close();
  }
});

test('empty snapshot formats cleanly and excludes the current event', async () => {
  const ctx = makeContext();
  const port = await ctx.listen();
  try {
    const res = await request(port, 'POST', '/events', {
      type: 'chat', eventId: 'p2-empty', user: { id: 'u1', name: 'u1' }, message: 'Astra, hi'
    });
    assert.equal(res.body.mode, 'reactive');
    assert.equal(res.body.meta.snapshotChat, 0);
    assert.equal(res.body.meta.snapshotEvents, 0);
    assert.ok(ctx.calls[0].system.includes('(none in window)'));
    assert.equal(ctx.calls[0].system.split('Astra, hi').length - 1, 0);
  } finally {
    await ctx.close();
  }
});
