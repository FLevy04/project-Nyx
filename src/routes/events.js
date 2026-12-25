'use strict';

const { randomUUID } = require('node:crypto');
const { HttpError, sendJson, readJsonBody, tokenMatches } = require('../utils/http');
const { upsertUser, recordChat, recordSnapshot, getReplyState } = require('../memory/automatic');
const { ProviderError } = require('../providers/errors');
const { createOverlay } = require('../expression/overlay');

function normalizeEvent(body, config) {
  const type = typeof body.type === 'string' ? body.type.trim().toLowerCase() : '';
  if (!config.eventTypes.includes(type)) {
    throw new HttpError(400, 'invalid_event_type', `Unsupported event type: ${type || '(empty)'}`);
  }

  let userInput = body.user;
  if (typeof userInput === 'string') userInput = { id: userInput, name: userInput };
  if (!userInput || typeof userInput !== 'object' || Array.isArray(userInput)) {
    userInput = {};
  }
  // Backward compatibility: older C# transports sent userId/userName at the
  // top level instead of nesting them under body.user.
  if (!userInput.id && !userInput.name &&
      (body.userId !== undefined || body.userName !== undefined)) {
    userInput = { id: body.userId, name: body.userName };
  }
  const userId = String(userInput.id || userInput.name || 'anonymous').trim() || 'anonymous';
  const userName = String(userInput.name || userInput.id || 'anonymous').trim() || 'anonymous';

  const eventId = typeof body.eventId === 'string' && body.eventId.trim()
    ? body.eventId.trim().slice(0, 128)
    : randomUUID();

  let timestamp = Date.now();
  if (body.timestamp !== undefined && body.timestamp !== null) {
    const parsed = Number(body.timestamp);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new HttpError(400, 'invalid_timestamp', 'timestamp must be a positive number');
    }
    timestamp = parsed < 1e12 ? Math.round(parsed * 1000) : Math.round(parsed);
  }

  const event = {
    eventId,
    type,
    user: { id: userId, name: userName },
    timestamp,
    channel: typeof body.channel === 'string' ? body.channel.slice(0, 256) : null,
    source: typeof body.source === 'string' ? body.source.slice(0, 64) : null,
    meta: body.meta && typeof body.meta === 'object' && !Array.isArray(body.meta) ? body.meta : {}
  };

  if (type === 'chat') {
    if (typeof body.message !== 'string' || !body.message.trim()) {
      throw new HttpError(400, 'invalid_message', 'Chat events require a non-empty message');
    }
    event.message = body.message;
  } else {
    event.summary = typeof body.summary === 'string' ? body.summary.slice(0, 1000) : null;
    event.payload = body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
      ? body.payload
      : {};
  }

  return event;
}

// Keep the transaction strictly around persistence: called before brain.handle
// and never held across an await, LLM call, or HTTP request.
function persistEvent(db, event) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = event.type === 'chat'
      ? recordChat(db, event)
      : recordSnapshot(db, event);
    // Only touch user stats when the event row was actually inserted.
    if (result.inserted && event.type === 'chat') {
      upsertUser(db, event.user, event.timestamp);
    }
    db.exec('COMMIT');
    return { duplicate: !result.inserted };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function isDatabaseBusy(err) {
  const text = `${err.code || ''} ${err.message || ''} ${err.errstr || ''}`.toLowerCase();
  return text.includes('sqlite_busy') || text.includes('sqlite_locked') ||
    text.includes('database is locked') || text.includes('database is busy') ||
    text.includes('database table is locked');
}

function createEventsRouter({ config, db, brain, log }) {
  const overlay = createOverlay({ config, db });

  function handleHealth(req, res) {
    sendJson(res, 200, {
      ok: true,
      status: 'ok',
      phase: config.phase,
      schemaVersion: config.db.schemaVersion,
      modes: config.modes,
      eventTypes: config.eventTypes,
      authRequired: Boolean(config.auth.token)
    });
  }

  async function handleEvent(req, res) {
    try {
      if (!tokenMatches(req.headers['x-backend-token'], config.auth.token)) {
        throw new HttpError(401, 'unauthorized', 'Invalid or missing backend token');
      }
      const body = await readJsonBody(req, config.server.maxBodyBytes);
      const event = normalizeEvent(body, config);
      const { duplicate } = persistEvent(db, event);
      event.duplicate = duplicate;

      // Reply-state decision table (all event types: chat_history and snapshots):
      //   duplicate + 'replied'                    -> no reply, already_replied
      //   duplicate + 'none'                       -> re-evaluate normally (no row rewrite)
      //   duplicate + 'failed' or 'pending'        -> retry decision (no new row)
      //   new row                                  -> normal flow
      const stored = getReplyState(db, event.eventId, event.type);
      event.replyState = stored ? stored.reply_state : null;
      if (duplicate && event.replyState === 'replied') {
        sendJson(res, 200, {
          ok: true,
          eventId: event.eventId,
          duplicate: true,
          mode: 'none',
          reply: null,
          overlay: [],
          meta: { skipped: 'already_replied' }
        });
        return;
      }

      const decision = await brain.handle(event);
      sendJson(res, 200, {
        ok: true,
        eventId: event.eventId,
        duplicate,
        mode: decision.mode,
        reply: decision.reply,
        overlay: overlay.build(event, decision),
        meta: decision.meta || {}
      });
    } catch (err) {
      if (err instanceof HttpError || err instanceof ProviderError) {
        sendJson(res, err.statusCode, { ok: false, error: { code: err.code, message: err.message } });
        return;
      }
      if (isDatabaseBusy(err)) {
        sendJson(res, 503, { ok: false, error: { code: 'database_busy', message: 'Database is busy' } });
        return;
      }
      if (log) log.error('event handling failed', { message: err.message });
      sendJson(res, 500, { ok: false, error: { code: 'internal_error', message: 'Internal server error' } });
    }
  }

  return { handleHealth, handleEvent };
}

module.exports = { createEventsRouter, normalizeEvent };
