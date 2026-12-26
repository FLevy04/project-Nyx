import { hasVisibleCharacters, nowIso, requireVisibleString } from './helpers.js';

/**
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function getCharacter(db) {
  const row = db.prepare(
    'SELECT id, name, core_prompt, language, style_rules, updated_at FROM character WHERE id = 1',
  ).get();
  if (!row) return null;
  if (!hasVisibleCharacters(row.name)
    || !hasVisibleCharacters(row.core_prompt)
    || !hasVisibleCharacters(row.language)) {
    return null;
  }
  return {
    id: Number(row.id),
    name: row.name,
    corePrompt: row.core_prompt,
    language: row.language,
    styleRules: typeof row.style_rules === 'string' ? row.style_rules : '',
    updatedAt: row.updated_at,
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ name: string, corePrompt: string, language: string, styleRules?: string, updatedAt?: string }} character
 */
export function upsertCharacter(db, character) {
  const name = requireVisibleString(character.name, 'character.name');
  const corePrompt = requireVisibleString(character.corePrompt, 'character.corePrompt');
  const language = requireVisibleString(character.language, 'character.language');
  const styleRules = typeof character.styleRules === 'string' ? character.styleRules : '';
  const updatedAt = character.updatedAt ?? nowIso();

  db.prepare(`
    INSERT INTO character (id, name, core_prompt, language, style_rules, updated_at)
    VALUES (1, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      core_prompt = excluded.core_prompt,
      language = excluded.language,
      style_rules = excluded.style_rules,
      updated_at = excluded.updated_at
  `).run(name, corePrompt, language, styleRules, updatedAt);

  return getCharacter(db);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function deleteCharacter(db) {
  const result = db.prepare('DELETE FROM character WHERE id = 1').run();
  return Number(result.changes) > 0;
}
