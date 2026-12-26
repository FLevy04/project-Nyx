import {
  booleanToInt,
  hasVisibleCharacters,
  nowIso,
  parseBoolean,
  RepositoryValidationError,
  requireInteger,
  requireVisibleString,
} from './helpers.js';

/**
 * @param {any} row
 */
function mapLoreRow(row) {
  if (!row) return null;
  if (row.kind !== 'core' && row.kind !== 'knowledge') return null;
  if (!hasVisibleCharacters(row.content)) return null;
  if (row.enabled !== 0 && row.enabled !== 1) return null;
  if (row.always_include !== 0 && row.always_include !== 1) return null;
  const priority = Number(row.priority);
  if (!Number.isSafeInteger(priority)) return null;
  return {
    id: Number(row.id),
    kind: row.kind,
    keyword: typeof row.keyword === 'string' ? row.keyword : '',
    content: row.content,
    enabled: parseBoolean(row.enabled),
    priority,
    alwaysInclude: parseBoolean(row.always_include),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ enabledOnly?: boolean }} [options]
 */
export function listLore(db, options = {}) {
  const rows = db.prepare(`
    SELECT id, kind, keyword, content, enabled, priority, always_include, created_at, updated_at
    FROM lore
    ORDER BY priority DESC, id ASC
  `).all();
  const result = [];
  for (const row of rows) {
    const mapped = mapLoreRow(row);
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
export function getLore(db, id) {
  const row = db.prepare(`
    SELECT id, kind, keyword, content, enabled, priority, always_include, created_at, updated_at
    FROM lore WHERE id = ?
  `).get(id);
  return mapLoreRow(row);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   kind: 'core' | 'knowledge',
 *   keyword?: string,
 *   content: string,
 *   enabled?: boolean,
 *   priority?: number,
 *   alwaysInclude?: boolean,
 *   createdAt?: string,
 *   updatedAt?: string,
 * }} input
 */
export function createLore(db, input) {
  if (input.kind !== 'core' && input.kind !== 'knowledge') {
    throw new RepositoryValidationError('lore.kind must be "core" or "knowledge".');
  }
  const content = requireVisibleString(input.content, 'lore.content');
  const keyword = typeof input.keyword === 'string' ? input.keyword : '';
  const priority = requireInteger(input.priority ?? 0, 'lore.priority', { min: -1000000, max: 1000000 });
  const enabled = booleanToInt(input.enabled ?? true, 'lore.enabled');
  const alwaysInclude = booleanToInt(input.alwaysInclude ?? false, 'lore.alwaysInclude');
  const timestamp = nowIso();
  const createdAt = input.createdAt ?? timestamp;
  const updatedAt = input.updatedAt ?? timestamp;

  const result = db.prepare(`
    INSERT INTO lore (kind, keyword, content, enabled, priority, always_include, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(input.kind, keyword, content, enabled, priority, alwaysInclude, createdAt, updatedAt);
  return getLore(db, Number(result.lastInsertRowid));
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 * @param {Record<string, any>} patch
 */
export function updateLore(db, id, patch) {
  const existing = getLore(db, id);
  if (!existing) return null;
  const next = {
    kind: patch.kind ?? existing.kind,
    keyword: patch.keyword ?? existing.keyword,
    content: patch.content ?? existing.content,
    enabled: patch.enabled ?? existing.enabled,
    priority: patch.priority ?? existing.priority,
    alwaysInclude: patch.alwaysInclude ?? existing.alwaysInclude,
  };
  if (next.kind !== 'core' && next.kind !== 'knowledge') {
    throw new RepositoryValidationError('lore.kind must be "core" or "knowledge".');
  }
  requireVisibleString(next.content, 'lore.content');
  requireInteger(next.priority, 'lore.priority', { min: -1000000, max: 1000000 });
  db.prepare(`
    UPDATE lore
    SET kind = ?, keyword = ?, content = ?, enabled = ?, priority = ?, always_include = ?, updated_at = ?
    WHERE id = ?
  `).run(
    next.kind,
    typeof next.keyword === 'string' ? next.keyword : '',
    next.content,
    booleanToInt(next.enabled, 'lore.enabled'),
    next.priority,
    booleanToInt(next.alwaysInclude, 'lore.alwaysInclude'),
    nowIso(),
    id,
  );
  return getLore(db, id);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 */
export function deleteLore(db, id) {
  const result = db.prepare('DELETE FROM lore WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}
