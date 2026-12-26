import { listLore } from '../db/repositories/lore.js';
import { getNumberSetting } from '../db/repositories/settings.js';

export const DEFAULT_MAX_LORE = 5;
export const DEFAULT_MAX_CONTEXT_CHARS = 4000;

/**
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeForRetrieval(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
export function tokenize(value) {
  const normalized = normalizeForRetrieval(value);
  if (!normalized) return [];
  return normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * @param {unknown} keywordText
 * @returns {string[][]}
 */
function keywordTokenGroups(keywordText) {
  if (typeof keywordText !== 'string') return [];
  const entries = keywordText.split(/[,;\n]+/).map((entry) => entry.trim()).filter(Boolean);
  const groups = [];
  for (const entry of entries) {
    const tokens = tokenize(entry);
    if (tokens.length > 0) groups.push(tokens);
  }
  return groups;
}

/**
 * @param {string[]} haystack
 * @param {string[]} needle
 * @returns {boolean}
 */
function containsTokenSequence(haystack, needle) {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    let matched = true;
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[start + offset] !== needle[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

/**
 * Deterministic keyword match with token boundaries and multi-word phrase support.
 *
 * @param {string} queryText
 * @param {string} keywordText
 * @returns {boolean}
 */
export function matchesLoreKeyword(queryText, keywordText) {
  const queryTokens = tokenize(queryText);
  if (queryTokens.length === 0) return false;
  const groups = keywordTokenGroups(keywordText);
  return groups.some((group) => containsTokenSequence(queryTokens, group));
}

/**
 * Pure, deterministic lore selector with count and character budgets.
 *
 * @param {{
 *   loreRows: Array<{
 *     id: number,
 *     kind: 'core' | 'knowledge',
 *     keyword: string,
 *     content: string,
 *     enabled: boolean,
 *     priority: number,
 *     alwaysInclude: boolean,
 *   }>,
 *   queryText?: string,
 *   maxLore?: number,
 *   maxContextChars?: number,
 * }} input
 */
export function selectLore(input) {
  const maxLore = Number.isSafeInteger(input.maxLore) && input.maxLore > 0
    ? input.maxLore
    : DEFAULT_MAX_LORE;
  const maxContextChars = Number.isSafeInteger(input.maxContextChars) && input.maxContextChars > 0
    ? input.maxContextChars
    : DEFAULT_MAX_CONTEXT_CHARS;

  const byPriority = (a, b) => {
    if (a.priority !== b.priority) return b.priority - a.priority;
    return a.id - b.id;
  };
  const rows = [...(input.loreRows ?? [])]
    .filter((row) => row && row.enabled)
    .sort(byPriority);

  const alwaysRows = rows.filter((row) => row.kind === 'core' || row.alwaysInclude === true);
  const knowledgeRows = rows.filter((row) => {
    if (row.kind === 'core' || row.alwaysInclude === true) return false;
    return matchesLoreKeyword(input.queryText ?? '', row.keyword);
  });

  const selected = [];
  let usedChars = 0;

  // Always-included/core lore gets first claim on the count and character
  // budgets. Optional knowledge fills only the remaining space.
  for (const row of [...alwaysRows, ...knowledgeRows]) {
    if (selected.length >= maxLore) break;
    if (typeof row.content !== 'string' || !row.content.trim()) continue;
    if (usedChars + row.content.length > maxContextChars) continue;
    selected.push(row);
    usedChars += row.content.length;
  }

  return selected.sort(byPriority);
}

/**
 * Read enabled lore and settings from DB, then select relevant entries.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ queryText?: string, maxLore?: number, maxContextChars?: number }} [options]
 */
export function retrieveLore(db, options = {}) {
  const maxLore = options.maxLore ?? getNumberSetting(db, 'maxLore', {
    fallback: DEFAULT_MAX_LORE,
    min: 1,
    max: 100,
  });
  const maxContextChars = options.maxContextChars ?? getNumberSetting(db, 'maxContextChars', {
    fallback: DEFAULT_MAX_CONTEXT_CHARS,
    min: 1,
    max: 1000000,
  });
  return selectLore({
    loreRows: listLore(db, { enabledOnly: true }),
    queryText: options.queryText ?? '',
    maxLore,
    maxContextChars,
  });
}
