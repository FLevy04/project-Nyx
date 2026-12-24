'use strict';

const { buildSnapshot } = require('../context/snapshot');

// Procedural expression selection: no LLM, no external calls.
// Conditions are generic rule terms: always, mode:<mode>, source:<source>,
// type:<eventType>, keyword:<text>, or plain text keywords (comma-separated AND).
const statementCache = new WeakMap();

function getStatements(db) {
  let statements = statementCache.get(db);
  if (!statements) {
    statements = {
      selectExpressions: db.prepare('SELECT * FROM expressions WHERE enabled = 1 ORDER BY id')
    };
    statementCache.set(db, statements);
  }
  return statements;
}

function parseCondition(condition) {
  return String(condition || '')
    .split(',')
    .map((term) => term.trim().toLowerCase())
    .filter(Boolean);
}

function specificity(terms) {
  return terms.filter((term) => term !== 'always').length;
}

function matchesCondition(terms, event, decision, contextText = '') {
  const haystack = `${event.message || event.type || ''}\n${decision.reply || ''}\n${contextText}`.toLowerCase();
  return terms.every((term) => {
    if (term === 'always') return true;
    const sep = term.indexOf(':');
    if (sep < 0) return haystack.includes(term);
    const key = term.slice(0, sep);
    const value = term.slice(sep + 1);
    if (key === 'mode') return decision.mode === value;
    if (key === 'source') return Boolean(decision.meta && decision.meta.source === value);
    if (key === 'type') return event.type === value;
    if (key === 'keyword') return haystack.includes(value);
    return false;
  });
}

function createOverlay({ config, db }) {
  function build(event, decision) {
    if (!config.overlay.enabled || !decision || decision.mode === 'none') return [];
    // Core may already supply explicit overlay commands.
    if (Array.isArray(decision.overlay) && decision.overlay.length) return decision.overlay;

    const cfg = config.overlay;
    const contextText = buildSnapshot(db, event, config).text;
    const matched = getStatements(db).selectExpressions.all()
      .map((row) => ({ row, terms: parseCondition(row.trigger_condition) }))
      .filter(({ terms }) => matchesCondition(terms, event, decision, contextText))
      .sort((a, b) => specificity(b.terms) - specificity(a.terms) || a.row.id - b.row.id)
      .slice(0, cfg.maxExpressions);

    const commands = [];
    const isProvider = Boolean(decision.meta && decision.meta.source === 'provider');
    if (cfg.typingToggle && isProvider) {
      commands.push({ type: 'typing', active: true, target: cfg.target });
    }
    for (const { row } of matched) {
      commands.push({
        type: 'expression',
        name: row.name,
        style: row.visual_style,
        target: cfg.target,
        durationMs: cfg.durationMs
      });
    }
    if (cfg.typingToggle && isProvider) {
      commands.push({ type: 'typing', active: false, target: cfg.target });
    }
    return commands;
  }

  return { build };
}

module.exports = { createOverlay, parseCondition, matchesCondition };
