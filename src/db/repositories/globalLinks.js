import {
  booleanToInt,
  hasVisibleCharacters,
  nowIso,
  parseBoolean,
  RepositoryValidationError,
  requireString,
} from './helpers.js';

/**
 * @param {string} value
 * @returns {string}
 */
function validateUrl(value) {
  const url = requireString(value, 'globalLink.url');
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new RepositoryValidationError('globalLink.url must be a valid http(s) URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RepositoryValidationError('globalLink.url must use http or https.');
  }
  return url;
}

/**
 * @param {any} row
 */
function mapLinkRow(row) {
  if (!row) return null;
  if (!hasVisibleCharacters(row.label)) return null;
  if (typeof row.url !== 'string' || !row.url.trim()) return null;
  try {
    const parsed = new URL(row.url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  if (row.enabled !== 0 && row.enabled !== 1) return null;
  return {
    id: Number(row.id),
    label: row.label,
    url: row.url,
    enabled: parseBoolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 */
function getLinkById(db, id) {
  const row = db.prepare(`
    SELECT id, label, url, enabled, created_at, updated_at
    FROM global_links WHERE id = ?
  `).get(id);
  return mapLinkRow(row);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ enabledOnly?: boolean }} [options]
 */
export function listGlobalLinks(db, options = {}) {
  const rows = db.prepare(`
    SELECT id, label, url, enabled, created_at, updated_at
    FROM global_links ORDER BY id ASC
  `).all();
  const result = [];
  for (const row of rows) {
    const mapped = mapLinkRow(row);
    if (!mapped) continue;
    if (options.enabledOnly && !mapped.enabled) continue;
    result.push(mapped);
  }
  return result;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ label: string, url: string, enabled?: boolean }} input
 */
export function createGlobalLink(db, input) {
  const label = requireString(input.label, 'globalLink.label');
  const url = validateUrl(input.url);
  const timestamp = nowIso();
  const result = db.prepare(`
    INSERT INTO global_links (label, url, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(label, url, booleanToInt(input.enabled ?? true, 'globalLink.enabled'), timestamp, timestamp);
  return getLinkById(db, Number(result.lastInsertRowid));
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 * @param {Record<string, any>} patch
 */
export function updateGlobalLink(db, id, patch) {
  const existing = getLinkById(db, id);
  if (!existing) return null;
  const label = requireString(patch.label ?? existing.label, 'globalLink.label');
  const url = validateUrl(patch.url ?? existing.url);
  db.prepare(`
    UPDATE global_links SET label = ?, url = ?, enabled = ?, updated_at = ?
    WHERE id = ?
  `).run(
    label,
    url,
    booleanToInt(patch.enabled ?? existing.enabled, 'globalLink.enabled'),
    nowIso(),
    id,
  );
  return getLinkById(db, id);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 */
export function deleteGlobalLink(db, id) {
  return Number(db.prepare('DELETE FROM global_links WHERE id = ?').run(id).changes) > 0;
}
