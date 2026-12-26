import { nowIso, requireInteger, requireString } from './helpers.js';

/**
 * @param {any} row
 */
function mapLogRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    requestId: row.request_id,
    endpoint: row.endpoint,
    viewer: typeof row.viewer === 'string' ? row.viewer : null,
    inputChars: Number(row.input_chars),
    replyText: typeof row.reply_text === 'string' ? row.reply_text : null,
    replyKind: typeof row.reply_kind === 'string' ? row.reply_kind : null,
    provider: typeof row.provider === 'string' ? row.provider : null,
    model: typeof row.model === 'string' ? row.model : null,
    errorCode: typeof row.error_code === 'string' ? row.error_code : null,
    latencyMs: row.latency_ms === null || row.latency_ms === undefined ? null : Number(row.latency_ms),
    topicId: row.topic_id === null || row.topic_id === undefined ? null : Number(row.topic_id),
    createdAt: row.created_at,
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   requestId: string,
 *   endpoint: string,
 *   viewer?: string | null,
 *   inputChars?: number,
 *   replyText?: string | null,
 *   replyKind?: string | null,
 *   provider?: string | null,
 *   model?: string | null,
 *   errorCode?: string | null,
 *   latencyMs?: number | null,
 *   topicId?: number | null,
 *   createdAt?: string,
 * }} input
 */
export function createGenerationLog(db, input) {
  const requestId = requireString(input.requestId, 'generationLog.requestId');
  const endpoint = requireString(input.endpoint, 'generationLog.endpoint');
  const inputChars = requireInteger(input.inputChars ?? 0, 'generationLog.inputChars', { min: 0, max: 100000000 });
  const latencyMs = input.latencyMs === undefined || input.latencyMs === null
    ? null
    : requireInteger(input.latencyMs, 'generationLog.latencyMs', { min: 0, max: 100000000 });
  const createdAt = input.createdAt ?? nowIso();

  const result = db.prepare(`
    INSERT INTO generation_logs (
      request_id, endpoint, viewer, input_chars, reply_text, reply_kind, provider, model,
      error_code, latency_ms, topic_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    requestId,
    endpoint,
    typeof input.viewer === 'string' ? input.viewer : null,
    inputChars,
    typeof input.replyText === 'string' ? input.replyText : null,
    typeof input.replyKind === 'string' ? input.replyKind : null,
    typeof input.provider === 'string' ? input.provider : null,
    typeof input.model === 'string' ? input.model : null,
    typeof input.errorCode === 'string' ? input.errorCode : null,
    latencyMs,
    Number.isSafeInteger(input.topicId) ? input.topicId : null,
    createdAt,
  );
  const row = db.prepare('SELECT * FROM generation_logs WHERE id = ?').get(Number(result.lastInsertRowid));
  return mapLogRow(row);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ limit?: number, offset?: number, endpoint?: string | null }} [options]
 */
export function listGenerationLogs(db, options = {}) {
  const limit = Number.isSafeInteger(options.limit) && options.limit > 0 ? Math.min(options.limit, 5000) : 100;
  const offset = Number.isSafeInteger(options.offset) && options.offset >= 0 ? options.offset : 0;
  const rows = options.endpoint
    ? db.prepare(`
        SELECT * FROM generation_logs WHERE endpoint = ?
        ORDER BY id DESC LIMIT ? OFFSET ?
      `).all(options.endpoint, limit, offset)
    : db.prepare('SELECT * FROM generation_logs ORDER BY id DESC LIMIT ? OFFSET ?').all(limit, offset);
  const result = [];
  for (const row of rows) {
    const mapped = mapLogRow(row);
    if (mapped) result.push(mapped);
  }
  return result;
}

/**
 * Delete generation logs older than an ISO timestamp.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} cutoffIso
 * @returns {number}
 */
export function pruneGenerationLogs(db, cutoffIso) {
  const result = db.prepare('DELETE FROM generation_logs WHERE created_at < ?').run(cutoffIso);
  return Number(result.changes);
}
