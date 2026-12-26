import { nowIso, RepositoryValidationError } from './helpers.js';

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} key
 * @returns {unknown}
 */
export function getSetting(db, key) {
  if (typeof key !== 'string' || !key.trim()) return undefined;
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return undefined;
  try {
    return JSON.parse(row.value);
  } catch {
    return undefined;
  }
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {Record<string, unknown>}
 */
export function listSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings ORDER BY key ASC').all();
  /** @type {Record<string, unknown>} */
  const result = {};
  for (const row of rows) {
    if (typeof row.key !== 'string' || typeof row.value !== 'string') continue;
    try {
      result[row.key] = JSON.parse(row.value);
    } catch {
      // Skip invalid rows created by direct database edits.
    }
  }
  return result;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} key
 * @param {unknown} value
 * @param {string} [updatedAt]
 */
export function setSetting(db, key, value, updatedAt = nowIso()) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(key)) {
    throw new RepositoryValidationError('Setting key must contain only letters, numbers, dots, underscores, or dashes.');
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new RepositoryValidationError('Setting value must be JSON-serializable.');
  }
  db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, serialized, updatedAt);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} key
 */
export function deleteSetting(db, key) {
  const result = db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  return Number(result.changes) > 0;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} key
 * @param {{ fallback: number, min?: number, max?: number }} options
 * @returns {number}
 */
export function getNumberSetting(db, key, options) {
  const { fallback, min = -Number.MAX_VALUE, max = Number.MAX_VALUE } = options;
  const value = getSetting(db, key);
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    return fallback;
  }
  return value;
}
