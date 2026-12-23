'use strict';

// Prepared statements and trigger list cached per database handle.
const statementCache = new WeakMap();
const triggerCache = new WeakMap();
const TRIGGER_TTL_MS = 30000;

function getStatements(db) {
  let statements = statementCache.get(db);
  if (!statements) {
    statements = {
      selectTriggerRule: db.prepare("SELECT config_json FROM rules WHERE name = 'trigger_names' AND enabled = 1"),
      selectUser: db.prepare(
        'SELECT user_id, status, first_seen, last_active, message_count FROM users WHERE user_id = ?'
      ),
      selectUniqueResponses: db.prepare('SELECT * FROM responses_unique WHERE user_id = ?')
    };
    statementCache.set(db, statements);
  }
  return statements;
}

// Trigger names are persona configuration: DB rule (editable) with optional
// TRIGGER_NAMES env override. Nothing is hardcoded in source.
function parseTriggerNames(db, config) {
  if (Array.isArray(config.reactive.triggerNames) && config.reactive.triggerNames.length) {
    return config.reactive.triggerNames;
  }
  const cached = triggerCache.get(db);
  if (cached && cached.expiresAt > Date.now()) return cached.names;

  const rule = getStatements(db).selectTriggerRule.get();
  let names = [];
  if (rule) {
    try {
      const parsed = JSON.parse(rule.config_json);
      if (Array.isArray(parsed.names)) {
        names = parsed.names.filter((n) => typeof n === 'string' && n.trim());
      }
    } catch {
      names = [];
    }
  }
  triggerCache.set(db, { names, expiresAt: Date.now() + TRIGGER_TTL_MS });
  return names;
}

function buildUserContext(db, event) {
  const statements = getStatements(db);
  const row = statements.selectUser.get(event.user.id);
  const messageCount = row ? Number(row.message_count) : 0;
  return {
    known: Boolean(row),
    messageCount,
    // Shield internal status labels (donor/mod/special_friend) from the prompt.
    statusShielded: messageCount > 1 ? 'returning viewer' : 'new viewer',
    uniqueResponses: statements.selectUniqueResponses.all(event.user.id)
  };
}

function formatUserContext(userContext) {
  return `Viewer context: ${userContext.statusShielded} (messages seen: ${userContext.messageCount}).`;
}

function selectUniqueResponse(userContext, message) {
  const lower = String(message || '').toLowerCase();
  for (const row of userContext.uniqueResponses) {
    const trigger = row.trigger ? String(row.trigger).trim().toLowerCase() : '';
    if (trigger && lower.includes(trigger)) return row.response;
  }
  for (const row of userContext.uniqueResponses) {
    if (!row.trigger || !String(row.trigger).trim()) return row.response;
  }
  return null;
}

module.exports = {
  parseTriggerNames,
  buildUserContext,
  formatUserContext,
  selectUniqueResponse
};
