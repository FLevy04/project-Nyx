import { booleanToInt, hasVisibleCharacters, nowIso, parseBoolean, requireVisibleString } from './helpers.js';

/**
 * @param {any} row
 */
function mapOverrideRow(row) {
  if (!row) return null;
  if (!hasVisibleCharacters(row.username)) return null;
  if (!hasVisibleCharacters(row.tone_prompt)) return null;
  if (row.enabled !== 0 && row.enabled !== 1) return null;
  return {
    id: Number(row.id),
    username: row.username,
    userId: typeof row.user_id === 'string' && row.user_id.trim() ? row.user_id.trim() : null,
    tonePrompt: row.tone_prompt,
    notes: typeof row.notes === 'string' ? row.notes : '',
    enabled: parseBoolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ enabledOnly?: boolean }} [options]
 */
export function listViewerOverrides(db, options = {}) {
  const rows = db.prepare(`
    SELECT id, username, user_id, tone_prompt, notes, enabled, created_at, updated_at
    FROM viewer_overrides
    ORDER BY updated_at DESC, id ASC
  `).all();
  const result = [];
  for (const row of rows) {
    const mapped = mapOverrideRow(row);
    if (!mapped) continue;
    if (options.enabledOnly && !mapped.enabled) continue;
    result.push(mapped);
  }
  return result;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ userId?: string | null, username?: string | null }} viewer
 */
export function findMatchingViewerOverride(db, viewer) {
  const userId = typeof viewer.userId === 'string' ? viewer.userId.trim() : '';
  const username = typeof viewer.username === 'string' ? viewer.username.trim() : '';
  const overrides = listViewerOverrides(db, { enabledOnly: true });

  if (userId) {
    return overrides.find((item) => item.userId && item.userId === userId) ?? null;
  }
  if (!username) return null;
  const lowered = username.toLowerCase();
  return overrides.find((item) => !item.userId && item.username.toLowerCase() === lowered) ?? null;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ username: string, userId?: string | null, tonePrompt: string, notes?: string, enabled?: boolean }} input
 */
export function createViewerOverride(db, input) {
  const username = requireVisibleString(input.username, 'viewerOverrides.username');
  const tonePrompt = requireVisibleString(input.tonePrompt, 'viewerOverrides.tonePrompt');
  const userId = typeof input.userId === 'string' && input.userId.trim() ? input.userId.trim() : null;
  const notes = typeof input.notes === 'string' ? input.notes : '';
  const timestamp = nowIso();
  const result = db.prepare(`
    INSERT INTO viewer_overrides (username, user_id, tone_prompt, notes, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    username,
    userId,
    tonePrompt,
    notes,
    booleanToInt(input.enabled ?? true, 'viewerOverrides.enabled'),
    timestamp,
    timestamp,
  );
  const row = db.prepare(`
    SELECT id, username, user_id, tone_prompt, notes, enabled, created_at, updated_at
    FROM viewer_overrides WHERE id = ?
  `).get(Number(result.lastInsertRowid));
  return mapOverrideRow(row);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 * @param {Record<string, any>} patch
 */
export function updateViewerOverride(db, id, patch) {
  const row = db.prepare(`
    SELECT id, username, user_id, tone_prompt, notes, enabled, created_at, updated_at
    FROM viewer_overrides WHERE id = ?
  `).get(id);
  const existing = mapOverrideRow(row);
  if (!existing) return null;
  const username = requireVisibleString(patch.username ?? existing.username, 'viewerOverrides.username');
  const tonePrompt = requireVisibleString(patch.tonePrompt ?? existing.tonePrompt, 'viewerOverrides.tonePrompt');
  const userIdValue = patch.userId !== undefined ? patch.userId : existing.userId;
  const userId = typeof userIdValue === 'string' && userIdValue.trim() ? userIdValue.trim() : null;
  const notes = typeof (patch.notes ?? existing.notes) === 'string' ? (patch.notes ?? existing.notes) : '';
  db.prepare(`
    UPDATE viewer_overrides
    SET username = ?, user_id = ?, tone_prompt = ?, notes = ?, enabled = ?, updated_at = ?
    WHERE id = ?
  `).run(
    username,
    userId,
    tonePrompt,
    notes,
    booleanToInt(patch.enabled ?? existing.enabled, 'viewerOverrides.enabled'),
    nowIso(),
    id,
  );
  const updated = db.prepare(`
    SELECT id, username, user_id, tone_prompt, notes, enabled, created_at, updated_at
    FROM viewer_overrides WHERE id = ?
  `).get(id);
  return mapOverrideRow(updated);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 */
export function deleteViewerOverride(db, id) {
  const result = db.prepare('DELETE FROM viewer_overrides WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}
