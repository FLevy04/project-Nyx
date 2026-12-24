'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { loadConfig } = require('../src/config');
const { openDatabase } = require('../src/memory/db');
const { createAdminServer, MAX_LIMIT, MAX_LENGTHS, mapConstraintError } = require('../admin/server');
const { createLogger } = require('../src/utils/logger');

const TOKEN = 'admin-secret';

function makeAdmin(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-admin-'));
  const env = Object.assign({
    DB_PATH: path.join(tmpDir, 'test.db'),
    ADMIN_ENABLED: 'true',
    ADMIN_TOKEN: TOKEN,
    ADMIN_HOST: '127.0.0.1'
  }, overrides.env);
  const config = loadConfig({ cwd: tmpDir, env, envFile: path.join(tmpDir, '.env') });
  const db = openDatabase(config);
  const server = createAdminServer({ config, db, log: createLogger('error') });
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
          fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
          resolve();
        });
      });
    }
  };
}

function request(port, method, urlPath, body, token = TOKEN) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const headers = {};
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (token !== null) headers['X-Admin-Token'] = token;
    const req = http.request({ hostname: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let parsed = raw;
        try { parsed = JSON.parse(raw); } catch { /* static HTML */ }
        resolve({ statusCode: res.statusCode, body: parsed, raw });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('auth: missing/wrong token is 401 on /api/*, correct token works, shell is public', async () => {
  const ctx = makeAdmin();
  const port = await ctx.listen();
  try {
    const missing = await request(port, 'GET', '/api/status', undefined, null);
    assert.equal(missing.statusCode, 401);
    assert.equal(missing.body.error.code, 'unauthorized');
    const wrong = await request(port, 'GET', '/api/lore-core', undefined, 'nope');
    assert.equal(wrong.statusCode, 401);

    const status = await request(port, 'GET', '/api/status');
    assert.equal(status.statusCode, 200);
    assert.equal(status.body.ok, true);
    assert.equal(status.body.writable, true);
    assert.equal(status.body.dbPath, ctx.config.db.path);
    assert.equal(status.body.schemaVersion, ctx.config.db.schemaVersion);
    assert.equal(status.body.phase, ctx.config.phase);
    assert.equal(status.body.phase, 6);
    assert.equal(status.body.counts.lore_core, 0);

    const shell = await request(port, 'GET', '/', undefined, null);
    assert.equal(shell.statusCode, 200);
    assert.ok(shell.raw.includes('Do not use during a live stream'));
  } finally {
    await ctx.close();
  }
});

test('lore-core CRUD roundtrip', async () => {
  const ctx = makeAdmin();
  const port = await ctx.listen();
  try {
    const created = await request(port, 'POST', '/api/lore-core', { key: 'tone', content: '  Calm and brief.  ', sort_order: 2 });
    assert.equal(created.statusCode, 201);
    assert.equal(created.body.row.content, 'Calm and brief.');
    const id = created.body.id;

    const list = await request(port, 'GET', '/api/lore-core');
    assert.equal(list.body.rows.length, 1);
    assert.equal(list.body.rows[0].key, 'tone');

    const updated = await request(port, 'PUT', `/api/lore-core/${id}`, { content: 'Warm and brief.' });
    assert.equal(updated.statusCode, 200);
    assert.equal(updated.body.row.content, 'Warm and brief.');

    const deleted = await request(port, 'DELETE', `/api/lore-core/${id}`);
    assert.equal(deleted.statusCode, 200);
    const after = await request(port, 'GET', '/api/lore-core');
    assert.equal(after.body.rows.length, 0);
  } finally {
    await ctx.close();
  }
});

test('lore-knowledge keywords must be a JSON array of strings', async () => {
  const ctx = makeAdmin();
  const port = await ctx.listen();
  try {
    const valid = await request(port, 'POST', '/api/lore-knowledge', {
      category: 'systems', key: 'gacha', content: 'Points are spent.', keywords: ['gacha', 'point'], sort_order: 0
    });
    assert.equal(valid.statusCode, 201);
    assert.deepEqual(JSON.parse(valid.body.row.keywords_json), ['gacha', 'point']);

    const invalid = await request(port, 'POST', '/api/lore-knowledge', {
      category: 'systems', key: 'bad', content: 'Bad keywords.', keywords_json: '{"a":1}'
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.body.error.code, 'invalid_field');
  } finally {
    await ctx.close();
  }
});

test('read-only collections reject writes and support filtered reads', async () => {
  const ctx = makeAdmin();
  const port = await ctx.listen();
  try {
    const post = await request(port, 'POST', '/api/users', { user_id: 'u1', username: 'u1' });
    assert.ok([404, 405].includes(post.statusCode));
    const put = await request(port, 'PUT', '/api/users/1', { username: 'x' });
    assert.ok([404, 405].includes(put.statusCode));
    const del = await request(port, 'DELETE', '/api/users/1');
    assert.ok([404, 405].includes(del.statusCode));

    ctx.db.prepare('INSERT INTO chat_history (event_id, user_id, username, message, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('e1', 'u1', 'u1', 'hello', Date.now());
    ctx.db.prepare('INSERT INTO chat_history (event_id, user_id, username, message, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('e2', 'u2', 'u2', 'hi', Date.now());
    const filtered = await request(port, 'GET', '/api/chat?user=u1');
    assert.equal(filtered.statusCode, 200);
    assert.equal(filtered.body.rows.length, 1);
    assert.equal(filtered.body.rows[0].event_id, 'e1');
    assert.equal(filtered.body.total, 1);
  } finally {
    await ctx.close();
  }
});

test('unknown fields rejected and SQL-ish values stored literally', async () => {
  const ctx = makeAdmin();
  const port = await ctx.listen();
  try {
    const unknown = await request(port, 'POST', '/api/lore-core', { key: 'k', content: 'v', evil: 1 });
    assert.equal(unknown.statusCode, 400);
    assert.equal(unknown.body.error.code, 'unknown_field');

    const injection = "x'; DROP TABLE lore_core; --";
    const created = await request(port, 'POST', '/api/lore-core', { key: injection, content: 'literal' });
    assert.equal(created.statusCode, 201);
    const list = await request(port, 'GET', '/api/lore-core');
    assert.equal(list.body.rows.length, 1);
    assert.equal(list.body.rows[0].key, injection);
  } finally {
    await ctx.close();
  }
});

test('hard limits: 256 KB body cap and limit clamped to 200', async () => {
  const ctx = makeAdmin();
  const port = await ctx.listen();
  try {
    const oversized = await request(port, 'POST', '/api/lore-core', { key: 'big', content: 'x'.repeat(300000) });
    assert.equal(oversized.statusCode, 413);
    assert.equal(oversized.body.error.code, 'payload_too_large');

    const clamped = await request(port, 'GET', '/api/lore-core?limit=500');
    assert.equal(clamped.statusCode, 200);
    assert.equal(clamped.body.limit, MAX_LIMIT);

    const badLimit = await request(port, 'GET', '/api/lore-core?limit=-1');
    assert.equal(badLimit.statusCode, 400);
    assert.equal(badLimit.body.error.code, 'invalid_limit');
  } finally {
    await ctx.close();
  }
});

test('rules/expressions boolean coercion and config_json validation', async () => {
  const ctx = makeAdmin();
  const port = await ctx.listen();
  try {
    const rule = await request(port, 'POST', '/api/rules', {
      name: 'test_rule', mode: 'all', config_json: { maxChars: 200 }, enabled: 'false'
    });
    assert.equal(rule.statusCode, 201);
    assert.equal(rule.body.row.enabled, 0);
    assert.equal(rule.body.row.config_json, '{"maxChars":200}');

    const badConfig = await request(port, 'POST', '/api/rules', {
      name: 'bad', mode: 'all', config_json: '{not-json'
    });
    assert.equal(badConfig.statusCode, 400);

    const expr = await request(port, 'POST', '/api/expressions', {
      name: 'wave', trigger_condition: 'always', visual_style: 'VTS_Wave', enabled: true
    });
    assert.equal(expr.statusCode, 201);
    assert.equal(expr.body.row.enabled, 1);
  } finally {
    await ctx.close();
  }
});

test('ADMIN_ENABLED=true with empty ADMIN_TOKEN fails config load', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-admin-cfg-'));
  try {
    assert.throws(
      () => loadConfig({ cwd: tmpDir, env: { ADMIN_ENABLED: 'true', ADMIN_TOKEN: '' }, envFile: path.join(tmpDir, '.env') }),
      /ADMIN_ENABLED=true requires ADMIN_TOKEN/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('unique violations map to 409 conflict across all editable tables', async () => {
  const ctx = makeAdmin();
  const port = await ctx.listen();
  try {
    const cases = [
      ['lore-core', { key: 'dup', content: 'one' }, { key: 'dup', content: 'two' }, 'key'],
      ['lore-knowledge', { category: 'c', key: 'k', content: 'one' }, { category: 'c', key: 'k', content: 'two' }, 'category, key'],
      ['rules', { name: 'r', mode: 'all' }, { name: 'r', mode: 'all' }, 'name'],
      ['expressions', { name: 'e', trigger_condition: 'always', visual_style: 's' }, { name: 'e', trigger_condition: 'always', visual_style: 's' }, 'name'],
      ['responses', { user_id: 'u', trigger: 'hi', response: 'one' }, { user_id: 'u', trigger: 'hi', response: 'two' }, 'user_id, trigger']
    ];
    for (const [collection, first, second, expectedColumns] of cases) {
      const a = await request(port, 'POST', `/api/${collection}`, first);
      assert.equal(a.statusCode, 201, collection);
      const b = await request(port, 'POST', `/api/${collection}`, second);
      assert.equal(b.statusCode, 409, collection);
      assert.equal(b.body.error.code, 'conflict', collection);
      assert.ok(b.body.error.message.includes(expectedColumns), `${collection}: ${b.body.error.message}`);
    }
  } finally {
    await ctx.close();
  }
});

test('constraint mapping leaves unexpected errors unchanged', () => {
  const unexpected = new Error('disk I/O error');
  assert.equal(mapConstraintError(unexpected), unexpected);
  const notNull = mapConstraintError(new Error('NOT NULL constraint failed: lore_core.key'));
  assert.equal(notNull.statusCode, 400);
  assert.equal(notNull.code, 'missing_field');
  const check = mapConstraintError(new Error('CHECK constraint failed: rules'));
  assert.equal(check.statusCode, 400);
  assert.equal(check.code, 'invalid_field');
});

test('per-field caps reject oversize values and accept exact limits', async () => {
  const ctx = makeAdmin();
  const port = await ctx.listen();
  try {
    const oversize = [
      ['lore-core', { key: 'k', content: 'x'.repeat(MAX_LENGTHS['lore-core'].content + 1) }, 'content'],
      ['rules', { name: 'r', mode: 'all', config_json: { pad: 'x'.repeat(MAX_LENGTHS.rules.config_json) } }, 'config_json'],
      ['lore-knowledge', { category: 'c', key: 'k', content: 'ok', keywords_json: ['x'.repeat(2100)] }, 'keywords_json']
    ];
    for (const [collection, payload, field] of oversize) {
      const res = await request(port, 'POST', `/api/${collection}`, payload);
      assert.equal(res.statusCode, 400, collection);
      assert.equal(res.body.error.code, 'field_too_long', collection);
      assert.equal(res.body.error.message, `${field} exceeds ${MAX_LENGTHS[collection][field]} characters`);
    }

    const exact = await request(port, 'POST', '/api/lore-core', {
      key: 'k', content: 'x'.repeat(MAX_LENGTHS['lore-core'].content)
    });
    assert.equal(exact.statusCode, 201);
    assert.equal(exact.body.row.content.length, MAX_LENGTHS['lore-core'].content);
  } finally {
    await ctx.close();
  }
});

test('keywords accepts array, JSON text, and comma-separated text with de-duplication', async () => {
  const ctx = makeAdmin();
  const port = await ctx.listen();
  try {
    const forms = [['gacha', 'point'], '["gacha","point"]', 'gacha, point'];
    const ids = [];
    for (let i = 0; i < forms.length; i++) {
      const res = await request(port, 'POST', '/api/lore-knowledge', {
        category: 'c', key: `k${i}`, content: 'Points are spent.', keywords: forms[i]
      });
      assert.equal(res.statusCode, 201, `form ${i}`);
      assert.equal(res.body.row.keywords_json, '["gacha","point"]');
      ids.push(res.body.id);
    }
    const deduped = await request(port, 'POST', '/api/lore-knowledge', {
      category: 'c', key: 'k-dup', content: 'Deduped.', keywords: 'gacha, point, gacha'
    });
    assert.equal(deduped.statusCode, 201);
    assert.equal(deduped.body.row.keywords_json, '["gacha","point"]');

    const bad = await request(port, 'POST', '/api/lore-knowledge', {
      category: 'c', key: 'bad', content: 'Bad.', keywords: '{"a":1}'
    });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.body.error.code, 'invalid_field');
  } finally {
    await ctx.close();
  }
});

test('PUT with an empty body is rejected with empty_update', async () => {
  const ctx = makeAdmin();
  const port = await ctx.listen();
  try {
    const created = await request(port, 'POST', '/api/lore-core', { key: 'k', content: 'v' });
    const empty = await request(port, 'PUT', `/api/lore-core/${created.body.id}`, {});
    assert.equal(empty.statusCode, 400);
    assert.equal(empty.body.error.code, 'empty_update');
    const row = ctx.db.prepare('SELECT updated_at FROM lore_core WHERE id = ?').get(created.body.id);
    assert.equal(row.updated_at, created.body.row.updated_at);
  } finally {
    await ctx.close();
  }
});
