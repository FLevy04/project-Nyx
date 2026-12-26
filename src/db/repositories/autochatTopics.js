import { validateAutochatTopic } from '../../brain/validators.js';
import { getEndpointConfig } from './endpointConfigs.js';
import { listGlobalLinks } from './globalLinks.js';
import {
  booleanToInt,
  hasVisibleCharacters,
  nowIso,
  parseBoolean,
  RepositoryValidationError,
  requireInteger,
  requireNumber,
  requireVisibleString,
} from './helpers.js';

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ title: string, facts: string, mustInclude: string[], fallbackText: string }} topic
 */
function assertTopicValid(db, topic) {
  const config = getEndpointConfig(db, 'autochat');
  const validation = validateAutochatTopic({
    topic,
    globalLinks: listGlobalLinks(db, { enabledOnly: true }),
    maxChars: config?.maxChars,
  });
  if (!validation.ok) {
    throw new RepositoryValidationError(`Invalid autochat topic: ${validation.message ?? 'validation failed.'}`);
  }
}

/**
 * @param {string[]} lines
 * @returns {string}
 */
function joinMustInclude(lines) {
  return lines.map((line) => String(line).trim()).filter(Boolean).join('\n');
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function parseMustInclude(value) {
  if (typeof value !== 'string') return [];
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/**
 * @param {unknown} input
 * @param {string} field
 * @returns {string[]}
 */
function normalizeMustInclude(input, field) {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new RepositoryValidationError(`${field} must be an array of non-empty strings.`);
  const result = [];
  for (const item of input) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new RepositoryValidationError(`${field} must contain only non-empty strings.`);
    }
    result.push(item.trim());
  }
  return result;
}

/**
 * @param {any} row
 */
function mapTopicRow(row) {
  if (!row) return null;
  if (!hasVisibleCharacters(row.title)) return null;
  if (!hasVisibleCharacters(row.facts)) return null;
  if (!hasVisibleCharacters(row.fallback_text)) return null;
  if (row.enabled !== 0 && row.enabled !== 1) return null;
  const mustInclude = parseMustInclude(row.must_include);
  if (mustInclude.some((item) => !hasVisibleCharacters(item))) return null;
  const weight = Number(row.weight);
  const cooldownMinutes = Number(row.cooldown_minutes);
  if (!Number.isFinite(weight) || weight < 0) return null;
  if (!Number.isSafeInteger(cooldownMinutes) || cooldownMinutes < 0) return null;
  return {
    id: Number(row.id),
    title: row.title,
    facts: row.facts,
    mustInclude,
    fallbackText: row.fallback_text,
    enabled: parseBoolean(row.enabled),
    weight,
    cooldownMinutes,
    lastUsedAt: typeof row.last_used_at === 'string' ? row.last_used_at : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 */
function getTopicById(db, id) {
  const row = db.prepare(`
    SELECT id, title, facts, must_include, fallback_text, enabled, weight, cooldown_minutes,
           last_used_at, created_at, updated_at
    FROM autochat_topics WHERE id = ?
  `).get(id);
  return mapTopicRow(row);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ enabledOnly?: boolean }} [options]
 */
export function listAutochatTopics(db, options = {}) {
  const rows = db.prepare(`
    SELECT id, title, facts, must_include, fallback_text, enabled, weight, cooldown_minutes,
           last_used_at, created_at, updated_at
    FROM autochat_topics ORDER BY id ASC
  `).all();
  const result = [];
  for (const row of rows) {
    const mapped = mapTopicRow(row);
    if (!mapped) continue;
    if (options.enabledOnly && !mapped.enabled) continue;
    result.push(mapped);
  }
  return result;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 */
export function getAutochatTopic(db, id) {
  return getTopicById(db, id);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   title: string,
 *   facts: string,
 *   mustInclude?: string[],
 *   fallbackText: string,
 *   enabled?: boolean,
 *   weight?: number,
 *   cooldownMinutes?: number,
 *   lastUsedAt?: string | null,
 * }} input
 */
export function createAutochatTopic(db, input) {
  const title = requireVisibleString(input.title, 'autochatTopic.title');
  const facts = requireVisibleString(input.facts, 'autochatTopic.facts');
  const fallbackText = requireVisibleString(input.fallbackText, 'autochatTopic.fallbackText');
  const mustInclude = normalizeMustInclude(input.mustInclude, 'autochatTopic.mustInclude');
  assertTopicValid(db, { title, facts, mustInclude, fallbackText });
  const weight = requireNumber(input.weight ?? 1, 'autochatTopic.weight', { min: 0, max: 1000000 });
  const cooldownMinutes = requireInteger(input.cooldownMinutes ?? 0, 'autochatTopic.cooldownMinutes', { min: 0, max: 1000000 });
  const timestamp = nowIso();
  const lastUsedAt = typeof input.lastUsedAt === 'string' ? input.lastUsedAt : null;
  const result = db.prepare(`
    INSERT INTO autochat_topics (
      title, facts, must_include, fallback_text, enabled, weight, cooldown_minutes,
      last_used_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    title,
    facts,
    joinMustInclude(mustInclude),
    fallbackText,
    booleanToInt(input.enabled ?? true, 'autochatTopic.enabled'),
    weight,
    cooldownMinutes,
    lastUsedAt,
    timestamp,
    timestamp,
  );
  return getTopicById(db, Number(result.lastInsertRowid));
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 * @param {Record<string, any>} patch
 */
export function updateAutochatTopic(db, id, patch) {
  const existing = getTopicById(db, id);
  if (!existing) return null;

  const title = requireVisibleString(patch.title ?? existing.title, 'autochatTopic.title');
  const facts = requireVisibleString(patch.facts ?? existing.facts, 'autochatTopic.facts');
  const fallbackText = requireVisibleString(patch.fallbackText ?? existing.fallbackText, 'autochatTopic.fallbackText');
  const mustInclude = patch.mustInclude !== undefined
    ? normalizeMustInclude(patch.mustInclude, 'autochatTopic.mustInclude')
    : existing.mustInclude;
  assertTopicValid(db, { title, facts, mustInclude, fallbackText });
  const weight = requireNumber(patch.weight ?? existing.weight, 'autochatTopic.weight', { min: 0, max: 1000000 });
  const cooldownMinutes = requireInteger(
    patch.cooldownMinutes ?? existing.cooldownMinutes,
    'autochatTopic.cooldownMinutes',
    { min: 0, max: 1000000 },
  );
  const lastUsedAt = patch.lastUsedAt !== undefined
    ? (typeof patch.lastUsedAt === 'string' ? patch.lastUsedAt : null)
    : existing.lastUsedAt;

  db.prepare(`
    UPDATE autochat_topics
    SET title = ?, facts = ?, must_include = ?, fallback_text = ?, enabled = ?, weight = ?,
        cooldown_minutes = ?, last_used_at = ?, updated_at = ?
    WHERE id = ?
  `).run(
    title,
    facts,
    joinMustInclude(mustInclude),
    fallbackText,
    booleanToInt(patch.enabled ?? existing.enabled, 'autochatTopic.enabled'),
    weight,
    cooldownMinutes,
    lastUsedAt,
    nowIso(),
    id,
  );
  return getTopicById(db, id);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 * @param {string} [usedAt]
 */
export function markAutochatTopicUsed(db, id, usedAt = nowIso()) {
  const result = db.prepare(
    'UPDATE autochat_topics SET last_used_at = ?, updated_at = ? WHERE id = ?',
  ).run(usedAt, usedAt, id);
  return Number(result.changes) > 0;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 */
export function deleteAutochatTopic(db, id) {
  return Number(db.prepare('DELETE FROM autochat_topics WHERE id = ?').run(id).changes) > 0;
}
