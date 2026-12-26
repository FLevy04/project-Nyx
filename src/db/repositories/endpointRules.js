import {
  booleanToInt,
  hasVisibleCharacters,
  nowIso,
  parseBoolean,
  requireInteger,
  requireVisibleString,
} from './helpers.js';

/**
 * @param {any} row
 */
function mapRuleRow(row) {
  if (!row) return null;
  if (!hasVisibleCharacters(row.endpoint)) return null;
  if (!hasVisibleCharacters(row.title)) return null;
  if (!hasVisibleCharacters(row.instruction)) return null;
  if (row.enabled !== 0 && row.enabled !== 1) return null;
  const priority = Number(row.priority);
  if (!Number.isSafeInteger(priority)) return null;
  return {
    id: Number(row.id),
    endpoint: row.endpoint,
    title: row.title,
    instruction: row.instruction,
    enabled: parseBoolean(row.enabled),
    priority,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ endpoint?: string | null, enabledOnly?: boolean }} [options]
 */
export function listEndpointRules(db, options = {}) {
  const rows = options.endpoint
    ? db.prepare(`
        SELECT id, endpoint, title, instruction, enabled, priority, created_at, updated_at
        FROM endpoint_rules
        WHERE endpoint = ?
        ORDER BY priority DESC, id ASC
      `).all(options.endpoint)
    : db.prepare(`
        SELECT id, endpoint, title, instruction, enabled, priority, created_at, updated_at
        FROM endpoint_rules
        ORDER BY endpoint ASC, priority DESC, id ASC
      `).all();
  const result = [];
  for (const row of rows) {
    const mapped = mapRuleRow(row);
    if (!mapped) continue;
    if (options.enabledOnly && !mapped.enabled) continue;
    result.push(mapped);
  }
  return result;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {(id: number) => any} getter
 * @param {number} id
 */
function getRuleById(db, id) {
  const row = db.prepare(`
    SELECT id, endpoint, title, instruction, enabled, priority, created_at, updated_at
    FROM endpoint_rules WHERE id = ?
  `).get(id);
  return mapRuleRow(row);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ endpoint: string, title: string, instruction: string, enabled?: boolean, priority?: number }} input
 */
export function createEndpointRule(db, input) {
  const endpoint = requireVisibleString(input.endpoint, 'endpointRule.endpoint');
  const title = requireVisibleString(input.title, 'endpointRule.title');
  const instruction = requireVisibleString(input.instruction, 'endpointRule.instruction');
  const priority = requireInteger(input.priority ?? 0, 'endpointRule.priority', { min: -1000000, max: 1000000 });
  const timestamp = nowIso();
  const result = db.prepare(`
    INSERT INTO endpoint_rules (endpoint, title, instruction, enabled, priority, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(endpoint, title, instruction, booleanToInt(input.enabled ?? true, 'endpointRule.enabled'), priority, timestamp, timestamp);
  return getRuleById(db, Number(result.lastInsertRowid));
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 * @param {Record<string, any>} patch
 */
export function updateEndpointRule(db, id, patch) {
  const existing = getRuleById(db, id);
  if (!existing) return null;
  const endpoint = requireVisibleString(patch.endpoint ?? existing.endpoint, 'endpointRule.endpoint');
  const title = requireVisibleString(patch.title ?? existing.title, 'endpointRule.title');
  const instruction = requireVisibleString(patch.instruction ?? existing.instruction, 'endpointRule.instruction');
  const priority = requireInteger(patch.priority ?? existing.priority, 'endpointRule.priority', { min: -1000000, max: 1000000 });
  db.prepare(`
    UPDATE endpoint_rules
    SET endpoint = ?, title = ?, instruction = ?, enabled = ?, priority = ?, updated_at = ?
    WHERE id = ?
  `).run(
    endpoint,
    title,
    instruction,
    booleanToInt(patch.enabled ?? existing.enabled, 'endpointRule.enabled'),
    priority,
    nowIso(),
    id,
  );
  return getRuleById(db, id);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 */
export function deleteEndpointRule(db, id) {
  return Number(db.prepare('DELETE FROM endpoint_rules WHERE id = ?').run(id).changes) > 0;
}
