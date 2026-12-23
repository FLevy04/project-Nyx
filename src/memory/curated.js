'use strict';

function getCoreLore(db) {
  return db.prepare('SELECT * FROM lore_core ORDER BY sort_order, id').all();
}

function getKnowledgeLore(db, category = null) {
  if (category) {
    return db.prepare('SELECT * FROM lore_knowledge WHERE category = ? ORDER BY sort_order, id').all(category);
  }
  return db.prepare('SELECT * FROM lore_knowledge ORDER BY category, sort_order, id').all();
}

function getUniqueResponses(db, userId) {
  return db.prepare('SELECT * FROM responses_unique WHERE user_id = ?').all(userId);
}

function getRules(db, mode = null) {
  if (mode) {
    return db.prepare('SELECT * FROM rules WHERE enabled = 1 AND mode = ? ORDER BY id').all(mode);
  }
  return db.prepare('SELECT * FROM rules WHERE enabled = 1 ORDER BY id').all();
}

function getExpressions(db) {
  return db.prepare('SELECT * FROM expressions WHERE enabled = 1 ORDER BY id').all();
}

module.exports = { getCoreLore, getKnowledgeLore, getUniqueResponses, getRules, getExpressions };
