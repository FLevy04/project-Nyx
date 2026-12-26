import { validateRequiredMentionConfig } from '../../brain/validators.js';
import {
  booleanToInt,
  hasVisibleCharacters,
  nowIso,
  parseBoolean,
  RepositoryValidationError,
  requireVisibleString,
} from './helpers.js';

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} endpoint
 * @returns {number}
 */
function requireEndpointMaxChars(db, endpoint) {
  const row = db.prepare('SELECT max_chars FROM endpoint_configs WHERE endpoint = ?').get(endpoint);
  const maxChars = row ? Number(row.max_chars) : NaN;
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) {
    throw new RepositoryValidationError(`Endpoint "${endpoint}" must have a valid max_chars configuration before adding required mentions.`);
  }
  return maxChars;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} endpoint
 * @param {string} needle
 */
function assertMentionFits(db, endpoint, needle) {
  const maxChars = requireEndpointMaxChars(db, endpoint);
  const validation = validateRequiredMentionConfig({ needle, maxChars });
  if (!validation.ok) throw new RepositoryValidationError(validation.message);
}

/**
 * @param {any} row
 */
function mapMentionRow(row) {
  if (!row) return null;
  if (!hasVisibleCharacters(row.endpoint)) return null;
  if (!hasVisibleCharacters(row.label)) return null;
  if (!hasVisibleCharacters(row.needle)) return null;
  if (row.enabled !== 0 && row.enabled !== 1) return null;
  return {
    id: Number(row.id),
    endpoint: row.endpoint,
    label: row.label,
    needle: row.needle,
    enabled: parseBoolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 */
function getMentionById(db, id) {
  const row = db.prepare(`
    SELECT id, endpoint, label, needle, enabled, created_at, updated_at
    FROM required_mentions WHERE id = ?
  `).get(id);
  return mapMentionRow(row);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ endpoint?: string | null, enabledOnly?: boolean }} [options]
 */
export function listRequiredMentions(db, options = {}) {
  const rows = options.endpoint
    ? db.prepare(`
        SELECT id, endpoint, label, needle, enabled, created_at, updated_at
        FROM required_mentions WHERE endpoint = ? ORDER BY id ASC
      `).all(options.endpoint)
    : db.prepare(`
        SELECT id, endpoint, label, needle, enabled, created_at, updated_at
        FROM required_mentions ORDER BY endpoint ASC, id ASC
      `).all();
  const result = [];
  for (const row of rows) {
    const mapped = mapMentionRow(row);
    if (!mapped) continue;
    if (options.enabledOnly && !mapped.enabled) continue;
    result.push(mapped);
  }
  return result;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ endpoint: string, label: string, needle: string, enabled?: boolean }} input
 */
export function createRequiredMention(db, input) {
  const endpoint = requireVisibleString(input.endpoint, 'requiredMention.endpoint');
  const label = requireVisibleString(input.label, 'requiredMention.label');
  const needle = requireVisibleString(input.needle, 'requiredMention.needle');
  assertMentionFits(db, endpoint, needle);
  const timestamp = nowIso();
  const result = db.prepare(`
    INSERT INTO required_mentions (endpoint, label, needle, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(endpoint, label, needle, booleanToInt(input.enabled ?? true, 'requiredMention.enabled'), timestamp, timestamp);
  return getMentionById(db, Number(result.lastInsertRowid));
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 * @param {Record<string, any>} patch
 */
export function updateRequiredMention(db, id, patch) {
  const existing = getMentionById(db, id);
  if (!existing) return null;
  const endpoint = requireVisibleString(patch.endpoint ?? existing.endpoint, 'requiredMention.endpoint');
  const label = requireVisibleString(patch.label ?? existing.label, 'requiredMention.label');
  const needle = requireVisibleString(patch.needle ?? existing.needle, 'requiredMention.needle');
  assertMentionFits(db, endpoint, needle);
  db.prepare(`
    UPDATE required_mentions
    SET endpoint = ?, label = ?, needle = ?, enabled = ?, updated_at = ?
    WHERE id = ?
  `).run(
    endpoint,
    label,
    needle,
    booleanToInt(patch.enabled ?? existing.enabled, 'requiredMention.enabled'),
    nowIso(),
    id,
  );
  return getMentionById(db, id);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 */
export function deleteRequiredMention(db, id) {
  return Number(db.prepare('DELETE FROM required_mentions WHERE id = ?').run(id).changes) > 0;
}
