'use strict';

const path = require('node:path');
const { loadConfig } = require('../src/config');
const { openDatabase } = require('../src/memory/db');

function seed(config, db) {
  const now = Date.now();
  const insertRule = db.prepare(`
    INSERT OR IGNORE INTO rules (name, mode, config_json, enabled, updated_at)
    VALUES (?, ?, ?, 1, ?)
  `);
  insertRule.run('chat_char_limit', 'all', JSON.stringify({ maxChars: config.chat.maxChars }), now);
  insertRule.run('trigger_names', 'reactive', JSON.stringify({ names: [] }), now);
  insertRule.run('idle_threshold_ms', 'proactive', JSON.stringify({ ms: 600000 }), now);
}

function main() {
  const cwd = path.resolve(__dirname, '..');
  const config = loadConfig({ cwd });
  const db = openDatabase(config);
  try {
    seed(config, db);
    const tables = ['lore_core', 'lore_knowledge', 'responses_unique', 'rules', 'expressions'];
    const counts = Object.fromEntries(
      tables.map((t) => [t, Number(db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c)])
    );
    console.log(JSON.stringify({ ok: true, db: config.db.path, counts }, null, 2));
  } finally {
    db.close();
  }
}

if (require.main === module) {
  main();
}

module.exports = { seed };
