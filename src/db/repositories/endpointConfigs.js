import { booleanToInt, hasVisibleCharacters, nowIso, parseBoolean, requireInteger, requireString } from './helpers.js';

/**
 * @param {any} row
 */
function mapConfigRow(row) {
  if (!row) return null;
  if (!hasVisibleCharacters(row.endpoint)) return null;
  if (row.enabled !== 0 && row.enabled !== 1) return null;
  const maxChars = Number(row.max_chars);
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) return null;
  return {
    endpoint: row.endpoint,
    enabled: parseBoolean(row.enabled),
    maxChars,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function listEndpointConfigs(db) {
  const rows = db.prepare(
    'SELECT endpoint, enabled, max_chars, updated_at FROM endpoint_configs ORDER BY endpoint ASC',
  ).all();
  const result = [];
  for (const row of rows) {
    const mapped = mapConfigRow(row);
    if (mapped) result.push(mapped);
  }
  return result;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} endpoint
 */
export function getEndpointConfig(db, endpoint) {
  if (typeof endpoint !== 'string' || !endpoint.trim()) return null;
  const row = db.prepare(
    'SELECT endpoint, enabled, max_chars, updated_at FROM endpoint_configs WHERE endpoint = ?',
  ).get(endpoint);
  return mapConfigRow(row);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ endpoint: string, enabled?: boolean, maxChars: number, updatedAt?: string }} input
 */
export function upsertEndpointConfig(db, input) {
  const endpoint = requireString(input.endpoint, 'endpointConfig.endpoint');
  const maxChars = requireInteger(input.maxChars, 'endpointConfig.maxChars', { min: 1, max: 1000000 });
  const updatedAt = input.updatedAt ?? nowIso();
  db.prepare(`
    INSERT INTO endpoint_configs (endpoint, enabled, max_chars, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET
      enabled = excluded.enabled,
      max_chars = excluded.max_chars,
      updated_at = excluded.updated_at
  `).run(endpoint, booleanToInt(input.enabled ?? true, 'endpointConfig.enabled'), maxChars, updatedAt);
  return getEndpointConfig(db, endpoint);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} endpoint
 */
export function deleteEndpointConfig(db, endpoint) {
  const result = db.prepare('DELETE FROM endpoint_configs WHERE endpoint = ?').run(endpoint);
  return Number(result.changes) > 0;
}
