'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('../src/config');
const { openDatabase } = require('../src/memory/db');
const { sendJson, readJsonBody, HttpError, tokenMatches } = require('../src/utils/http');
const { createLogger } = require('../src/utils/logger');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_ADMIN_BODY_BYTES = 256 * 1024;
const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8']
};

const READ_ONLY = {
  users: {
    table: 'users',
    sql: 'SELECT * FROM users ORDER BY last_active DESC, user_id LIMIT ? OFFSET ?',
    countSql: 'SELECT COUNT(*) AS c FROM users'
  },
  chat: {
    table: 'chat_history',
    sql: 'SELECT * FROM chat_history ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
    countSql: 'SELECT COUNT(*) AS c FROM chat_history',
    filter: { column: 'user_id', query: 'user', sql: 'SELECT * FROM chat_history WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?', countSql: 'SELECT COUNT(*) AS c FROM chat_history WHERE user_id = ?' }
  },
  events: {
    table: 'snapshots',
    sql: 'SELECT * FROM snapshots ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
    countSql: 'SELECT COUNT(*) AS c FROM snapshots',
    filter: { column: 'event_type', query: 'type', sql: 'SELECT * FROM snapshots WHERE event_type = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?', countSql: 'SELECT COUNT(*) AS c FROM snapshots WHERE event_type = ?' }
  },
  memory: {
    table: 'memory_auto',
    sql: 'SELECT * FROM memory_auto ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
    countSql: 'SELECT COUNT(*) AS c FROM memory_auto'
  }
};

// Static whitelist of editable tables/columns; every value is bound with ?.
const EDITABLE = {
  'lore-core': {
    table: 'lore_core',
    columns: ['key', 'content', 'sort_order'],
    required: ['key', 'content'],
    strings: ['key', 'content'],
    integers: ['sort_order'],
    maxLengths: { key: 128, content: 4096 },
    defaults: { sort_order: 0 },
    selectSql: 'SELECT * FROM lore_core ORDER BY sort_order, id LIMIT ? OFFSET ?',
    countSql: 'SELECT COUNT(*) AS c FROM lore_core',
    insertSql: 'INSERT INTO lore_core (key, content, sort_order, updated_at) VALUES (?, ?, ?, ?)',
    updateSql: 'UPDATE lore_core SET key = ?, content = ?, sort_order = ?, updated_at = ? WHERE id = ?',
    deleteSql: 'DELETE FROM lore_core WHERE id = ?',
    getSql: 'SELECT * FROM lore_core WHERE id = ?'
  },
  'lore-knowledge': {
    table: 'lore_knowledge',
    columns: ['category', 'key', 'content', 'keywords_json', 'sort_order'],
    required: ['category', 'key', 'content'],
    strings: ['category', 'key', 'content'],
    integers: ['sort_order'],
    jsonArrays: ['keywords_json'],
    aliases: { keywords: 'keywords_json' },
    maxLengths: { category: 128, key: 128, content: 4096, keywords_json: 2048 },
    defaults: { keywords_json: '[]', sort_order: 0 },
    selectSql: 'SELECT * FROM lore_knowledge ORDER BY category, sort_order, id LIMIT ? OFFSET ?',
    countSql: 'SELECT COUNT(*) AS c FROM lore_knowledge',
    insertSql: 'INSERT INTO lore_knowledge (category, key, content, keywords_json, sort_order, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    updateSql: 'UPDATE lore_knowledge SET category = ?, key = ?, content = ?, keywords_json = ?, sort_order = ?, updated_at = ? WHERE id = ?',
    deleteSql: 'DELETE FROM lore_knowledge WHERE id = ?',
    getSql: 'SELECT * FROM lore_knowledge WHERE id = ?'
  },
  responses: {
    table: 'responses_unique',
    columns: ['user_id', 'trigger', 'response'],
    required: ['user_id', 'response'],
    strings: ['user_id', 'trigger', 'response'],
    nullable: ['trigger'],
    maxLengths: { user_id: 128, trigger: 128, response: 1024 },
    defaults: {},
    selectSql: 'SELECT * FROM responses_unique ORDER BY user_id, id LIMIT ? OFFSET ?',
    countSql: 'SELECT COUNT(*) AS c FROM responses_unique',
    insertSql: 'INSERT INTO responses_unique (user_id, trigger, response, updated_at) VALUES (?, ?, ?, ?)',
    updateSql: 'UPDATE responses_unique SET user_id = ?, trigger = ?, response = ?, updated_at = ? WHERE id = ?',
    deleteSql: 'DELETE FROM responses_unique WHERE id = ?',
    getSql: 'SELECT * FROM responses_unique WHERE id = ?'
  },
  rules: {
    table: 'rules',
    columns: ['name', 'mode', 'config_json', 'enabled'],
    required: ['name', 'mode'],
    strings: ['name', 'mode', 'config_json'],
    booleans: ['enabled'],
    jsonObjects: ['config_json'],
    maxLengths: { name: 128, mode: 32, config_json: 8192 },
    defaults: { config_json: '{}', enabled: 1 },
    selectSql: 'SELECT * FROM rules ORDER BY id LIMIT ? OFFSET ?',
    countSql: 'SELECT COUNT(*) AS c FROM rules',
    insertSql: 'INSERT INTO rules (name, mode, config_json, enabled, updated_at) VALUES (?, ?, ?, ?, ?)',
    updateSql: 'UPDATE rules SET name = ?, mode = ?, config_json = ?, enabled = ?, updated_at = ? WHERE id = ?',
    deleteSql: 'DELETE FROM rules WHERE id = ?',
    getSql: 'SELECT * FROM rules WHERE id = ?'
  },
  expressions: {
    table: 'expressions',
    columns: ['name', 'trigger_condition', 'visual_style', 'enabled'],
    required: ['name', 'trigger_condition', 'visual_style'],
    strings: ['name', 'trigger_condition', 'visual_style'],
    booleans: ['enabled'],
    maxLengths: { name: 128, trigger_condition: 256, visual_style: 128 },
    defaults: { enabled: 1 },
    selectSql: 'SELECT * FROM expressions ORDER BY id LIMIT ? OFFSET ?',
    countSql: 'SELECT COUNT(*) AS c FROM expressions',
    insertSql: 'INSERT INTO expressions (name, trigger_condition, visual_style, enabled, updated_at) VALUES (?, ?, ?, ?, ?)',
    updateSql: 'UPDATE expressions SET name = ?, trigger_condition = ?, visual_style = ?, enabled = ?, updated_at = ? WHERE id = ?',
    deleteSql: 'DELETE FROM expressions WHERE id = ?',
    getSql: 'SELECT * FROM expressions WHERE id = ?'
  }
};

// Exported so tests can assert exact per-field caps.
const MAX_LENGTHS = Object.fromEntries(
  Object.entries(EDITABLE).map(([collection, meta]) => [collection, meta.maxLengths])
);

function mapConstraintError(err) {
  if (!(err instanceof Error)) return err;
  const text = `${err.message || ''} ${err.errstr || ''} ${err.code || ''}`;
  const unique = /UNIQUE constraint failed:\s*((?:[A-Za-z0-9_]+\.[A-Za-z0-9_]+(?:\s*,\s*)?)+)/i.exec(text);
  if (unique) {
    const columns = unique[1].split(',').map((part) => part.trim().split('.').pop()).filter(Boolean);
    return new HttpError(409, 'conflict', `duplicate value for ${columns.join(', ')}`);
  }
  const notNull = /NOT NULL constraint failed:\s*([A-Za-z0-9_]+\.[A-Za-z0-9_]+)/i.exec(text);
  if (notNull) {
    const col = notNull[1].trim().split('.').pop();
    return new HttpError(400, 'missing_field', `${col} is required`);
  }
  if (/FOREIGN KEY constraint failed|CHECK constraint failed/i.test(text)) {
    return new HttpError(400, 'invalid_field', 'Constraint validation failed');
  }
  return err;
}

function runWrite(fn) {
  try {
    return fn();
  } catch (err) {
    throw mapConstraintError(err);
  }
}

const statementCache = new WeakMap();

function getStatements(db) {
  let statements = statementCache.get(db);
  if (!statements) {
    statements = { read: {}, edit: {} };
    for (const [name, meta] of Object.entries(READ_ONLY)) {
      statements.read[name] = {
        select: db.prepare(meta.sql),
        count: db.prepare(meta.countSql)
      };
      if (meta.filter) {
        statements.read[name].filtered = db.prepare(meta.filter.sql);
        statements.read[name].filteredCount = db.prepare(meta.filter.countSql);
      }
    }
    for (const [name, meta] of Object.entries(EDITABLE)) {
      statements.edit[name] = {
        select: db.prepare(meta.selectSql),
        count: db.prepare(meta.countSql),
        insert: db.prepare(meta.insertSql),
        update: db.prepare(meta.updateSql),
        delete: db.prepare(meta.deleteSql),
        get: db.prepare(meta.getSql)
      };
    }
    statements.counts = Object.fromEntries(
      [...Object.values(READ_ONLY), ...Object.values(EDITABLE)].map((meta) => [
        meta.table,
        db.prepare(`SELECT COUNT(*) AS c FROM ${meta.table}`)
      ])
    );
    statementCache.set(db, statements);
  }
  return statements;
}

function parsePagination(url) {
  const rawLimit = url.searchParams.get('limit');
  const rawOffset = url.searchParams.get('offset');
  let limit = DEFAULT_LIMIT;
  if (rawLimit !== null) {
    const num = Number(rawLimit);
    if (!Number.isInteger(num) || num < 0) throw new HttpError(400, 'invalid_limit', 'limit must be a non-negative integer');
    limit = Math.min(num, MAX_LIMIT);
  }
  let offset = 0;
  if (rawOffset !== null) {
    const num = Number(rawOffset);
    if (!Number.isInteger(num) || num < 0) throw new HttpError(400, 'invalid_offset', 'offset must be a non-negative integer');
    offset = num;
  }
  return { limit, offset };
}

function parseId(raw) {
  if (!/^\d+$/.test(raw)) throw new HttpError(400, 'invalid_id', 'id must be a positive integer');
  return Number(raw);
}

function validateAndCoerce(meta, body, isUpdate) {
  const out = {};
  const allowed = new Set(meta.columns);
  const aliases = meta.aliases || {};
  for (const rawKey of Object.keys(body)) {
    const key = aliases[rawKey] || rawKey;
    if (!allowed.has(key)) {
      throw new HttpError(400, 'unknown_field', `Unknown field: ${key}`);
    }
    let value = body[rawKey];
    if (meta.booleans && meta.booleans.includes(key)) {
      const text = String(value).trim().toLowerCase();
      if (['1', 'true', 'yes', 'on'].includes(text)) value = 1;
      else if (['0', 'false', 'no', 'off'].includes(text)) value = 0;
      else throw new HttpError(400, 'invalid_field', `${key} must be a boolean`);
    } else if (meta.integers && meta.integers.includes(key)) {
      const num = Number(value);
      if (!Number.isInteger(num)) throw new HttpError(400, 'invalid_field', `${key} must be an integer`);
      value = num;
    } else if (meta.jsonArrays && meta.jsonArrays.includes(key)) {
      // Three accepted forms: a JSON array, JSON array text, or comma-separated text.
      let parsed = value;
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.startsWith('[')) {
          try {
            parsed = JSON.parse(trimmed);
          } catch {
            throw new HttpError(400, 'invalid_field', `${key} must be a JSON array of strings`);
          }
        } else if (trimmed.startsWith('{')) {
          throw new HttpError(400, 'invalid_field', `${key} must be a JSON array of strings`);
        } else {
          parsed = trimmed.split(',');
        }
      }
      if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
        throw new HttpError(400, 'invalid_field', `${key} must be a JSON array of strings`);
      }
      const unique = [];
      for (const item of parsed) {
        const cleaned = item.trim();
        if (cleaned && !unique.includes(cleaned)) unique.push(cleaned);
      }
      value = JSON.stringify(unique);
    } else if (meta.jsonObjects && meta.jsonObjects.includes(key)) {
      let parsed = value;
      if (typeof value === 'string') {
        try {
          parsed = JSON.parse(value);
        } catch {
          throw new HttpError(400, 'invalid_field', `${key} must be a JSON object`);
        }
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new HttpError(400, 'invalid_field', `${key} must be a JSON object`);
      }
      value = JSON.stringify(parsed);
    } else {
      // String field.
      if (value === null || value === undefined) value = '';
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new HttpError(400, 'invalid_field', `${key} must be a string`);
      }
      value = String(value).trim();
      if (!value && meta.nullable && meta.nullable.includes(key)) value = null;
    }
    const maxLength = meta.maxLengths && meta.maxLengths[key];
    if (maxLength !== undefined && value !== null && typeof value === 'string' && value.length > maxLength) {
      throw new HttpError(400, 'field_too_long', `${key} exceeds ${maxLength} characters`);
    }
    out[key] = value;
  }

  // POST requires all mandatory fields; PUT allows partial updates but rejects
  // empty values for any mandatory field that is supplied.
  const requiredKeys = isUpdate ? meta.required.filter((k) => k in out) : meta.required;
  for (const key of requiredKeys) {
    const val = out[key];
    if (val === undefined || val === null || (typeof val === 'string' && !val.trim())) {
      throw new HttpError(400, 'missing_field', `${key} is required`);
    }
  }
  if (isUpdate && !Object.keys(out).length) {
    throw new HttpError(400, 'empty_update', 'At least one field is required');
  }
  return Object.assign({}, meta.defaults, out);
}

function createAdminServer({ config, db, log }) {
  const statements = getStatements(db);

  function serveStatic(res, filename, contentType) {
    const filePath = path.join(PUBLIC_DIR, filename);
    fs.readFile(filePath, (err, data) => {
      if (err) {
        sendJson(res, 500, { ok: false, error: { code: 'static_error', message: 'Unable to read admin UI' } });
        return;
      }
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': data.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(data);
    });
  }

  async function handleApi(req, res, url) {
    if (!tokenMatches(req.headers['x-admin-token'], config.admin.token)) {
      throw new HttpError(401, 'unauthorized', 'Invalid or missing admin token');
    }
    const pathname = url.pathname;
    const method = req.method;

    if (pathname === '/api/status' && method === 'GET') {
      const counts = {};
      for (const [table, stmt] of Object.entries(statements.counts)) {
        counts[table] = Number(stmt.get().c);
      }
      sendJson(res, 200, {
        ok: true,
        dbPath: config.db.path,
        schemaVersion: config.db.schemaVersion,
        phase: config.phase,
        writable: true,
        counts
      });
      return;
    }

    const parts = pathname.split('/').filter(Boolean); // ['api', collection, id?]
    if (parts[0] !== 'api' || parts.length < 2 || parts.length > 3) {
      throw new HttpError(404, 'not_found', 'Endpoint not found');
    }
    const collection = parts[1];

    if (READ_ONLY[collection]) {
      if (method !== 'GET') throw new HttpError(405, 'method_not_allowed', 'Read-only collection');
      const { limit, offset } = parsePagination(url);
      const meta = READ_ONLY[collection];
      const stmts = statements.read[collection];
      const filterValue = meta.filter ? url.searchParams.get(meta.filter.query) : null;
      const rows = filterValue !== null && filterValue !== ''
        ? stmts.filtered.all(filterValue, limit, offset)
        : stmts.select.all(limit, offset);
      const total = filterValue !== null && filterValue !== ''
        ? Number(stmts.filteredCount.get(filterValue).c)
        : Number(stmts.count.get().c);
      sendJson(res, 200, { ok: true, rows, total, limit, offset });
      return;
    }

    const meta = EDITABLE[collection];
    if (!meta) throw new HttpError(404, 'not_found', 'Unknown collection');
    const stmts = statements.edit[collection];
    const id = parts.length === 3 ? parseId(parts[2]) : null;

    if (method === 'GET' && id === null) {
      const { limit, offset } = parsePagination(url);
      const rows = stmts.select.all(limit, offset);
      sendJson(res, 200, { ok: true, rows, total: Number(stmts.count.get().c), limit, offset });
      return;
    }
    if (method === 'POST' && id === null) {
      const body = await readJsonBody(req, MAX_ADMIN_BODY_BYTES);
      const values = validateAndCoerce(meta, body, false);
      const params = meta.columns.map((c) => values[c] !== undefined ? values[c] : null);
      const info = runWrite(() => stmts.insert.run(...params, Date.now()));
      const row = stmts.get.get(Number(info.lastInsertRowid));
      sendJson(res, 201, { ok: true, id: Number(info.lastInsertRowid), row });
      return;
    }
    if (method === 'PUT' && id !== null) {
      const existing = stmts.get.get(id);
      if (!existing) throw new HttpError(404, 'not_found', 'Row not found');
      const body = await readJsonBody(req, MAX_ADMIN_BODY_BYTES);
      if (!Object.keys(body).length) throw new HttpError(400, 'empty_update', 'At least one field is required');
      const base = Object.fromEntries(meta.columns.map((c) => [c, existing[c]]));
      const values = validateAndCoerce(meta, Object.assign({}, base, body), true);
      const params = meta.columns.map((c) => values[c] !== undefined ? values[c] : null);
      runWrite(() => stmts.update.run(...params, Date.now(), id));
      sendJson(res, 200, { ok: true, row: stmts.get.get(id) });
      return;
    }
    if (method === 'DELETE' && id !== null) {
      const info = runWrite(() => stmts.delete.run(id));
      if (info.changes === 0) throw new HttpError(404, 'not_found', 'Row not found');
      sendJson(res, 200, { ok: true, deleted: true });
      return;
    }
    throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
  }

  return http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url, `http://${config.admin.host}`);
    } catch {
      sendJson(res, 400, { ok: false, error: { code: 'invalid_url', message: 'Invalid request URL' } });
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      try {
        await handleApi(req, res, url);
      } catch (err) {
        if (err instanceof HttpError) {
          sendJson(res, err.statusCode, { ok: false, error: { code: err.code, message: err.message } });
          return;
        }
        if (log) log.error('admin api error', { message: err.message });
        sendJson(res, 500, { ok: false, error: { code: 'internal_error', message: 'Internal server error' } });
      }
      return;
    }
    const staticFile = STATIC_FILES[url.pathname];
    if (staticFile && req.method === 'GET') {
      serveStatic(res, staticFile[0], staticFile[1]);
      return;
    }
    sendJson(res, 404, { ok: false, error: { code: 'not_found', message: 'Endpoint not found' } });
  });
}

function main() {
  const config = loadConfig();
  if (!config.admin.enabled) {
    throw new Error('Admin is disabled: set ADMIN_ENABLED=true and ADMIN_TOKEN before running npm run admin');
  }
  if (!config.admin.token) {
    throw new Error('ADMIN_ENABLED=true requires ADMIN_TOKEN');
  }
  const log = createLogger(config.logLevel);
  const db = openDatabase(config);
  const server = createAdminServer({ config, db, log });
  server.listen(config.admin.port, config.admin.host, () => {
    log.info('admin listening (on-demand only)', { host: config.admin.host, port: config.admin.port });
  });

  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('admin shutting down', { signal });
    server.close(() => {
      db.close();
      process.exit(0);
    });
  }
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  return { config, db, server };
}

if (require.main === module) {
  main();
}

module.exports = { createAdminServer, main, validateAndCoerce, mapConstraintError, EDITABLE, READ_ONLY, MAX_LIMIT, MAX_ADMIN_BODY_BYTES, MAX_LENGTHS };
