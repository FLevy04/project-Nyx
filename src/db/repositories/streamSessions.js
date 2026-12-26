import {
  hasVisibleCharacters,
  nowIso,
  parseBoolean,
  RepositoryValidationError,
  requireVisibleString,
} from './helpers.js';

/**
 * @param {any} row
 */
function mapSessionRow(row) {
  if (!row) return null;
  if (!hasVisibleCharacters(row.title)) return null;
  if (row.active !== 0 && row.active !== 1) return null;
  return {
    id: Number(row.id),
    broadcastId: typeof row.broadcast_id === 'string' && row.broadcast_id.trim()
      ? row.broadcast_id.trim()
      : null,
    title: row.title,
    game: typeof row.game === 'string' ? row.game : '',
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    active: parseBoolean(row.active),
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 */
function getSessionById(db, id) {
  const row = db.prepare(`
    SELECT id, broadcast_id, title, game, started_at, updated_at, active
    FROM stream_sessions WHERE id = ?
  `).get(id);
  return mapSessionRow(row);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function getActiveStreamSession(db) {
  const row = db.prepare(`
    SELECT id, broadcast_id, title, game, started_at, updated_at, active
    FROM stream_sessions
    WHERE active = 1
    ORDER BY started_at DESC, id DESC
    LIMIT 1
  `).get();
  return mapSessionRow(row);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ broadcastId?: string | null, title: string, game?: string, startedAt?: string }} input
 */
export function startStreamSession(db, input) {
  const title = requireVisibleString(input.title, 'streamSession.title');
  const game = typeof input.game === 'string' ? input.game.trim() : '';
  const broadcastId = typeof input.broadcastId === 'string' && input.broadcastId.trim()
    ? input.broadcastId.trim()
    : null;
  const timestamp = nowIso();
  const startedAt = input.startedAt ?? timestamp;

  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(
      'UPDATE stream_sessions SET active = 0, updated_at = ? WHERE active = 1',
    ).run(timestamp);
    const result = db.prepare(`
      INSERT INTO stream_sessions (broadcast_id, title, game, started_at, updated_at, active)
      VALUES (?, ?, ?, ?, ?, 1)
    `).run(broadcastId, title, game, startedAt, timestamp);
    db.exec('COMMIT;');
    return getSessionById(db, Number(result.lastInsertRowid));
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Preserve original error.
    }
    throw error;
  }
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ title?: string, game?: string }} patch
 */
export function updateActiveStreamSession(db, patch) {
  const active = getActiveStreamSession(db);
  if (!active) return null;

  let title = active.title;
  let game = active.game;
  if (patch.title !== undefined) {
    if (typeof patch.title !== 'string') throw new RepositoryValidationError('streamSession.title must be a string.');
    if (patch.title.trim()) title = patch.title.trim();
  }
  if (patch.game !== undefined) {
    if (typeof patch.game !== 'string') throw new RepositoryValidationError('streamSession.game must be a string.');
    if (patch.game.trim()) game = patch.game.trim();
  }

  db.prepare(`
    UPDATE stream_sessions SET title = ?, game = ?, updated_at = ?
    WHERE id = ? AND active = 1
  `).run(title, game, nowIso(), active.id);
  return getSessionById(db, active.id);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function endActiveStreamSession(db) {
  const result = db.prepare(
    'UPDATE stream_sessions SET active = 0, updated_at = ? WHERE active = 1',
  ).run(nowIso());
  return Number(result.changes) > 0;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ limit?: number }} [options]
 */
export function listStreamSessions(db, options = {}) {
  const limit = Number.isSafeInteger(options.limit) && options.limit > 0 ? Math.min(options.limit, 1000) : 100;
  const rows = db.prepare(`
    SELECT id, broadcast_id, title, game, started_at, updated_at, active
    FROM stream_sessions ORDER BY started_at DESC, id DESC LIMIT ?
  `).all(limit);
  const result = [];
  for (const row of rows) {
    const mapped = mapSessionRow(row);
    if (mapped) result.push(mapped);
  }
  return result;
}
