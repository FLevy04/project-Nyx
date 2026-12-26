import { validateFallbackTemplate } from '../../brain/validators.js';
import {
  booleanToInt,
  hasVisibleCharacters,
  nowIso,
  parseBoolean,
  RepositoryValidationError,
  requireInteger,
  requireString,
  requireVisibleString,
} from './helpers.js';

/**
 * Validate fallback content against the endpoint config and active required
 * mentions before it is stored.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} endpoint
 * @param {string} purpose
 * @param {string} content
 */
function assertTemplateValid(db, endpoint, purpose, content) {
  if (purpose !== 'fallback') return;
  const configRow = db.prepare(
    'SELECT max_chars FROM endpoint_configs WHERE endpoint = ?',
  ).get(endpoint);
  const maxChars = configRow ? Number(configRow.max_chars) : NaN;
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) {
    throw new RepositoryValidationError(`Endpoint "${endpoint}" must have a valid max_chars configuration before saving a fallback template.`);
  }
  const mentionRows = db.prepare(
    'SELECT needle FROM required_mentions WHERE endpoint = ? AND enabled = 1 ORDER BY id ASC',
  ).all(endpoint);
  const requiredMentions = mentionRows.map((row) => row.needle);
  const validation = validateFallbackTemplate({
    endpoint,
    content,
    maxChars,
    requiredMentions,
    sampleUsername: 'Viewer',
  });
  if (!validation.ok) {
    throw new RepositoryValidationError(`Invalid fallback template: ${validation.message ?? 'validation failed.'}`);
  }
}

/**
 * @param {any} row
 */
function mapTemplateRow(row) {
  if (!row) return null;
  if (!hasVisibleCharacters(row.endpoint)) return null;
  if (!hasVisibleCharacters(row.purpose)) return null;
  if (!hasVisibleCharacters(row.content)) return null;
  if (row.enabled !== 0 && row.enabled !== 1) return null;
  const priority = Number(row.priority);
  if (!Number.isSafeInteger(priority)) return null;
  return {
    id: Number(row.id),
    endpoint: row.endpoint,
    purpose: row.purpose,
    content: row.content,
    enabled: parseBoolean(row.enabled),
    priority,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 */
function getTemplateById(db, id) {
  const row = db.prepare(`
    SELECT id, endpoint, purpose, content, enabled, priority, created_at, updated_at
    FROM templates WHERE id = ?
  `).get(id);
  return mapTemplateRow(row);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ endpoint: string, purpose?: string, enabledOnly?: boolean }} [options]
 */
export function listTemplates(db, options = {}) {
  const endpoint = options.endpoint;
  const purpose = options.purpose ?? 'fallback';
  const rows = endpoint
    ? db.prepare(`
        SELECT id, endpoint, purpose, content, enabled, priority, created_at, updated_at
        FROM templates
        WHERE endpoint = ? AND purpose = ?
        ORDER BY priority DESC, id ASC
      `).all(endpoint, purpose)
    : db.prepare(`
        SELECT id, endpoint, purpose, content, enabled, priority, created_at, updated_at
        FROM templates
        WHERE purpose = ?
        ORDER BY endpoint ASC, priority DESC, id ASC
      `).all(purpose);

  const result = [];
  for (const row of rows) {
    const mapped = mapTemplateRow(row);
    if (!mapped) continue;
    if (options.enabledOnly && !mapped.enabled) continue;
    result.push(mapped);
  }
  return result;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ endpoint: string, purpose?: string, content: string, enabled?: boolean, priority?: number }} input
 */
export function createTemplate(db, input) {
  const endpoint = requireString(input.endpoint, 'template.endpoint');
  const purpose = requireString(input.purpose ?? 'fallback', 'template.purpose');
  const content = requireVisibleString(input.content, 'template.content');
  assertTemplateValid(db, endpoint, purpose, content);
  const priority = requireInteger(input.priority ?? 0, 'template.priority', { min: -1000000, max: 1000000 });
  const timestamp = nowIso();
  const result = db.prepare(`
    INSERT INTO templates (endpoint, purpose, content, enabled, priority, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(endpoint, purpose, content, booleanToInt(input.enabled ?? true, 'template.enabled'), priority, timestamp, timestamp);
  return getTemplateById(db, Number(result.lastInsertRowid));
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 * @param {Record<string, any>} patch
 */
export function updateTemplate(db, id, patch) {
  const existing = getTemplateById(db, id);
  if (!existing) return null;
  const endpoint = requireString(patch.endpoint ?? existing.endpoint, 'template.endpoint');
  const purpose = requireString(patch.purpose ?? existing.purpose, 'template.purpose');
  const content = requireVisibleString(patch.content ?? existing.content, 'template.content');
  assertTemplateValid(db, endpoint, purpose, content);
  const priority = requireInteger(patch.priority ?? existing.priority, 'template.priority', { min: -1000000, max: 1000000 });
  db.prepare(`
    UPDATE templates
    SET endpoint = ?, purpose = ?, content = ?, enabled = ?, priority = ?, updated_at = ?
    WHERE id = ?
  `).run(
    endpoint,
    purpose,
    content,
    booleanToInt(patch.enabled ?? existing.enabled, 'template.enabled'),
    priority,
    nowIso(),
    id,
  );
  return getTemplateById(db, id);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 */
export function deleteTemplate(db, id) {
  return Number(db.prepare('DELETE FROM templates WHERE id = ?').run(id).changes) > 0;
}
