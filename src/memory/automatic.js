'use strict';

// Cache prepared statements once per database handle (no re-prepare per chat event).
const statementCache = new WeakMap();

function getStatements(db) {
  let statements = statementCache.get(db);
  if (!statements) {
    statements = {
      upsertUser: db.prepare(`
        INSERT INTO users (user_id, username, first_seen, last_active, message_count)
        VALUES (?, ?, ?, ?, 1)
        ON CONFLICT(user_id) DO UPDATE SET
          username = excluded.username,
          last_active = excluded.last_active,
          message_count = users.message_count + 1
      `),
      selectUser: db.prepare('SELECT * FROM users WHERE user_id = ?'),
      insertChat: db.prepare(`
        INSERT INTO chat_history
          (event_id, user_id, username, message, channel, source, created_at, meta_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(event_id) DO NOTHING
      `),
      insertSnapshot: db.prepare(`
        INSERT INTO snapshots
          (event_id, event_type, user_id, summary, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(event_id) DO NOTHING
      `),
      getReplyState: db.prepare('SELECT reply_state, reply_text FROM chat_history WHERE event_id = ?'),
      setReplyState: db.prepare('UPDATE chat_history SET reply_state = ?, reply_text = ? WHERE event_id = ?')
    };
    statementCache.set(db, statements);
  }
  return statements;
}

// Prepared lazily: a pinned schemaVersion 3 DB has no snapshot reply columns.
const snapshotReplyCache = new WeakMap();

function getSnapshotReplyStatements(db) {
  let statements = snapshotReplyCache.get(db);
  if (!statements) {
    statements = {
      get: db.prepare('SELECT reply_state, reply_text FROM snapshots WHERE event_id = ?'),
      set: db.prepare('UPDATE snapshots SET reply_state = ?, reply_text = ? WHERE event_id = ?')
    };
    snapshotReplyCache.set(db, statements);
  }
  return statements;
}

function upsertUser(db, user, now) {
  const statements = getStatements(db);
  const userId = user.id;
  const username = user.name || userId;
  statements.upsertUser.run(userId, username, now, now);
  return statements.selectUser.get(userId);
}

function recordChat(db, event) {
  const info = getStatements(db).insertChat.run(
    event.eventId,
    event.user.id,
    event.user.name,
    event.message,
    event.channel || null,
    event.source || null,
    event.timestamp,
    JSON.stringify(event.meta || {})
  );
  const inserted = info.changes > 0;
  return { rowId: inserted ? Number(info.lastInsertRowid) : null, inserted };
}

function recordSnapshot(db, event) {
  const info = getStatements(db).insertSnapshot.run(
    event.eventId,
    event.type,
    event.user.id,
    event.summary || null,
    JSON.stringify(event.payload || {}),
    event.timestamp
  );
  const inserted = info.changes > 0;
  return { rowId: inserted ? Number(info.lastInsertRowid) : null, inserted };
}

function getReplyState(db, eventId, type = 'chat') {
  const row = type === 'chat'
    ? getStatements(db).getReplyState.get(eventId)
    : getSnapshotReplyStatements(db).get.get(eventId);
  return row || null;
}

function setReplyState(db, eventId, state, replyText = null, type = 'chat') {
  if (type === 'chat') {
    getStatements(db).setReplyState.run(state, replyText, eventId);
  } else {
    getSnapshotReplyStatements(db).set.run(state, replyText, eventId);
  }
}

module.exports = { upsertUser, recordChat, recordSnapshot, getReplyState, setReplyState };
