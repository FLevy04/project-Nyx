'use strict';

// Prepared statements cached once per database handle.
const statementCache = new WeakMap();

function getStatements(db) {
  let statements = statementCache.get(db);
  if (!statements) {
    statements = {
      selectCore: db.prepare('SELECT * FROM lore_core ORDER BY sort_order, id'),
      selectKnowledge: db.prepare('SELECT * FROM lore_knowledge ORDER BY category, sort_order, id')
    };
    statementCache.set(db, statements);
  }
  return statements;
}

function parseKeywords(row) {
  try {
    const parsed = JSON.parse(row.keywords_json);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((k) => typeof k === 'string')
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
  } catch {
    return [];
  }
}

// Keyword/intent selection is the fast default (no embeddings in Phase 1).
// Substring matching intentionally supports affixed forms (e.g. "gosong" in "gosongin").
function selectKnowledge(rows, text, maxChunks) {
  const haystack = String(text || '').toLowerCase();
  const scored = [];
  for (const row of rows) {
    const keywords = parseKeywords(row);
    const matches = keywords.filter((k) => haystack.includes(k));
    if (matches.length > 0) scored.push({ row, score: matches.length });
  }
  scored.sort((a, b) => b.score - a.score || a.row.id - b.row.id);
  return scored.slice(0, maxChunks).map((entry) => entry.row);
}

// Topic cues come from the incoming message plus the activity snapshot.
function buildLore(db, event, config, topicText = event.message) {
  const statements = getStatements(db);
  const core = statements.selectCore.all().filter((r) => r.content && r.content.trim());
  const knowledge = selectKnowledge(
    statements.selectKnowledge.all(),
    topicText,
    config.reactive.maxKnowledgeChunks
  ).filter((r) => r.content && r.content.trim());
  return { core, knowledge };
}

function formatLore(lore) {
  const coreLines = lore.core.map((r) => `- ${r.content.trim()}`);
  const knowledgeLines = lore.knowledge.map((r) => `- [${r.category}] ${r.content.trim()}`);
  return [
    'CORE IDENTITY (always active):',
    ...(coreLines.length ? coreLines : ['(none configured)']),
    'RELEVANT KNOWLEDGE (selected by topic):',
    ...(knowledgeLines.length ? knowledgeLines : ['(none matched)'])
  ].join('\n');
}

module.exports = { buildLore, formatLore, selectKnowledge, parseKeywords };
