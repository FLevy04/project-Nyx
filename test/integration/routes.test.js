import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../../src/server.js';
import { createAutochatTopic, getAutochatTopic } from '../../src/db/repositories/autochatTopics.js';
import { createRequiredMention } from '../../src/db/repositories/requiredMentions.js';
import { createTemplate } from '../../src/db/repositories/templates.js';
import {
  getActiveStreamSession,
  listStreamSessions,
  startStreamSession,
} from '../../src/db/repositories/streamSessions.js';
import { listGenerationLogs } from '../../src/db/repositories/generationLogs.js';
import { startFakeProvider } from '../fixtures/fake-provider.js';
import {
  createCaptureLogger,
  createPipelineConfig,
  createPipelineDb,
  fakeCompletion,
} from '../fixtures/pipeline.js';

/**
 * @param {{
 *   baseUrl?: string,
 *   configOverrides?: Record<string, string>,
 *   db?: import('node:sqlite').DatabaseSync,
 *   dbOptions?: Record<string, any>,
 *   now?: () => number,
 *   random?: () => number,
 * }} [options]
 */
async function startRouteServer(options = {}) {
  const config = createPipelineConfig(
    options.baseUrl ?? 'http://127.0.0.1:9/v1',
    options.configOverrides,
  );
  const db = options.db ?? createPipelineDb(options.dbOptions);
  const { logger, logs } = createCaptureLogger();
  const server = createServer({
    config,
    db,
    logger,
    now: options.now,
    random: options.random,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const url = `http://127.0.0.1:${address.port}`;

  return {
    url,
    config,
    db,
    logs,
    async close() {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
      try {
        db.close();
      } catch {
        // Ignore duplicate close when a test owns the database.
      }
    },
  };
}

/**
 * @param {Record<string, any>} harness
 * @param {string} path
 * @param {Record<string, any>} body
 * @param {Record<string, string>} [extraHeaders]
 */
function postJson(harness, path, body, extraHeaders = {}) {
  return fetch(`${harness.url}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': harness.config.apiKey,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
}

/**
 * @param {Response} response
 * @param {string} expectedText
 * @param {'generated' | 'fallback'} expectedKind
 */
async function assertPlainSuccess(response, expectedText, expectedKind) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.ok(response.headers.get('x-nyx-request-id'));
  assert.equal(response.headers.get('x-nyx-reply-kind'), expectedKind);
  const text = await response.text();
  assert.equal(text, expectedText);
  assert.ok(text.trim().length > 0);
  return text;
}

/**
 * @param {Response} response
 * @param {number} expectedStatus
 * @param {string} expectedCode
 */
async function assertJsonError(response, expectedStatus, expectedCode) {
  assert.equal(response.status, expectedStatus);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json/);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.error.code, expectedCode);
  assert.equal(typeof body.error.message, 'string');
  assert.ok(body.error.message.length > 0);
  assert.equal(body.error.requestId, response.headers.get('x-nyx-request-id'));
  return body;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ title?: string, weight?: number, cooldownMinutes?: number, lastUsedAt?: string | null }} [overrides]
 */
function addAutochatTopic(db, overrides = {}) {
  const title = overrides.title ?? 'Topic';
  const token = `!${title.toLowerCase().replace(/[^a-z0-9]/g, '') || 'topic'}`;
  return createAutochatTopic(db, {
    title,
    facts: `Facts for ${title}. Say ${token}.`,
    mustInclude: [token],
    fallbackText: `Say ${token} for ${title}.`,
    weight: overrides.weight ?? 1,
    cooldownMinutes: overrides.cooldownMinutes ?? 0,
    lastUsedAt: overrides.lastUsedAt ?? null,
  });
}

test('all four generation endpoints require a valid x-api-key', async () => {
  const harness = await startRouteServer();
  try {
    const endpoints = [
      ['/api/chat', { username: 'Viewer', message: 'Hi' }],
      ['/api/stream', { streamTitle: 'Title' }],
      ['/api/greetings', { username: 'Viewer' }],
      ['/api/autochat', {}],
    ];
    for (const [path, body] of endpoints) {
      const missing = await fetch(`${harness.url}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      await assertJsonError(missing, 401, 'unauthorized');

      const wrong = await postJson(harness, path, body, { 'x-api-key': 'wrong-key' });
      await assertJsonError(wrong, 401, 'unauthorized');
    }
  } finally {
    await harness.close();
  }
});

test('chat returns generated plain text with contract headers and logs metadata', async () => {
  const fake = await startFakeProvider({
    responses: [fakeCompletion('Hello from the model!')],
  });
  const harness = await startRouteServer({ baseUrl: fake.baseUrl });
  try {
    const response = await postJson(harness, '/api/chat', {
      username: 'Viewer',
      userId: 'user-1',
      message: 'Hello there',
    });
    await assertPlainSuccess(response, 'Hello from the model!', 'generated');
    const requestId = response.headers.get('x-nyx-request-id');
    assert.equal(fake.requests.length, 1);

    const rows = listGenerationLogs(harness.db, { limit: 5 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].requestId, requestId);
    assert.equal(rows[0].endpoint, 'chat');
    assert.equal(rows[0].viewer, 'Viewer');
    assert.equal(rows[0].replyKind, 'generated');
  } finally {
    await harness.close();
    await fake.close();
  }
});

test('chat updates active stream session state from payload', async () => {
  const fake = await startFakeProvider({
    responses: [fakeCompletion('Chat reply')],
  });
  const harness = await startRouteServer({ baseUrl: fake.baseUrl });
  try {
    startStreamSession(harness.db, {
      broadcastId: 'old-broadcast',
      title: 'Old Stream Title',
      game: 'Old Game',
    });

    const response = await postJson(harness, '/api/chat', {
      username: 'Viewer',
      message: 'What are we playing?',
      currentGame: 'New Game',
      streamTitle: 'New Stream Title',
    });
    await assertPlainSuccess(response, 'Chat reply', 'generated');

    const active = getActiveStreamSession(harness.db);
    assert.equal(active.title, 'New Stream Title');
    assert.equal(active.game, 'New Game');
    assert.equal(active.broadcastId, 'old-broadcast');

    const systemPrompt = fake.requests[0].body.messages[0].content;
    assert.ok(systemPrompt.includes('New Stream Title'));
    assert.ok(systemPrompt.includes('New Game'));
    assert.ok(!systemPrompt.includes('Old Stream Title'));
    assert.ok(!systemPrompt.includes('Old Game'));
  } finally {
    await harness.close();
    await fake.close();
  }
});

test('chat validation errors return 400 JSON with clear codes', async () => {
  const harness = await startRouteServer();
  try {
    for (const [path, body] of [
      ['/api/chat', {}],
      ['/api/chat', { username: 'Viewer' }],
      ['/api/chat', { username: '   ', message: 'Hi' }],
      ['/api/chat', { username: 'Viewer', message: 'Hi', userId: 42 }],
      ['/api/stream', {}],
      ['/api/stream', { streamTitle: '   ' }],
      ['/api/greetings', {}],
      ['/api/greetings', { username: null }],
      ['/api/autochat', { currentGame: 123 }],
    ]) {
      const response = await postJson(harness, path, body);
      const error = await assertJsonError(response, 400, 'validation_error');
      assert.ok(error.error.message.length > 0);
    }
  } finally {
    await harness.close();
  }
});

test('chat uses a validated template fallback and never returns 200 with an empty body', async () => {
  const fake = await startFakeProvider({
    responses: [fakeCompletion(' \u200B\uFEFF ')],
  });
  const harness = await startRouteServer({ baseUrl: fake.baseUrl });
  try {
    createTemplate(harness.db, {
      endpoint: 'chat',
      content: 'Fallback chat reply.',
    });

    const fallback = await postJson(harness, '/api/chat', {
      username: 'Viewer',
      message: 'Hello',
    });
    await assertPlainSuccess(fallback, 'Fallback chat reply.', 'fallback');

    harness.db.prepare('DELETE FROM templates').run();
    const failed = await postJson(harness, '/api/chat', {
      username: 'Viewer',
      message: 'Hello again',
    });
    await assertJsonError(failed, 503, 'provider_empty_response');
  } finally {
    await harness.close();
    await fake.close();
  }
});

test('stream starts a fresh session and old stream state never leaks into the prompt', async () => {
  const fake = await startFakeProvider({
    responses: [fakeCompletion('Welcome to the new stream!')],
  });
  const harness = await startRouteServer({ baseUrl: fake.baseUrl });
  try {
    startStreamSession(harness.db, {
      broadcastId: 'old',
      title: 'Old Stream Title',
      game: 'Old Game',
    });

    const response = await postJson(harness, '/api/stream', {
      streamTitle: 'New Stream Title',
      currentGame: 'New Game',
      broadcastId: 'new-broadcast',
    });
    await assertPlainSuccess(response, 'Welcome to the new stream!', 'generated');

    const active = getActiveStreamSession(harness.db);
    assert.equal(active.title, 'New Stream Title');
    assert.equal(active.game, 'New Game');
    assert.equal(active.broadcastId, 'new-broadcast');
    const sessions = listStreamSessions(harness.db, { limit: 10 });
    assert.equal(sessions.filter((session) => session.active).length, 1);

    const systemPrompt = fake.requests[0].body.messages[0].content;
    assert.ok(systemPrompt.includes('New Stream Title'));
    assert.ok(systemPrompt.includes('New Game'));
    assert.ok(!systemPrompt.includes('Old Stream Title'));
    assert.ok(!systemPrompt.includes('Old Game'));
  } finally {
    await harness.close();
    await fake.close();
  }
});

test('stream repairs or falls back so required mentions are never omitted', async () => {
  const fake = await startFakeProvider({
    responses: [fakeCompletion('Welcome to the stream!')],
  });
  const harness = await startRouteServer({ baseUrl: fake.baseUrl });
  try {
    const needle = 'https://example.test/links';
    createRequiredMention(harness.db, { endpoint: 'stream', label: 'Links', needle });

    const response = await postJson(harness, '/api/stream', {
      streamTitle: 'Test Stream',
      currentGame: 'Test Game',
    });
    const text = await assertPlainSuccess(
      response,
      `Welcome to the stream! ${needle}`,
      'generated',
    );
    assert.ok(text.includes(needle));
  } finally {
    await harness.close();
    await fake.close();
  }
});

test('stream starts a new session even when generation ultimately fails', async () => {
  const fake = await startFakeProvider({
    responses: [{ status: 500, json: { error: { message: 'down' } } }],
  });
  const harness = await startRouteServer({ baseUrl: fake.baseUrl });
  try {
    startStreamSession(harness.db, {
      broadcastId: 'old',
      title: 'Old Stream Title',
      game: 'Old Game',
    });

    const response = await postJson(harness, '/api/stream', {
      streamTitle: 'Failed New Title',
      currentGame: 'Failed New Game',
      broadcastId: 'failed-new',
    });
    await assertJsonError(response, 503, 'provider_unavailable');

    const active = getActiveStreamSession(harness.db);
    assert.equal(active.title, 'Failed New Title');
    assert.equal(active.game, 'Failed New Game');
    assert.equal(active.broadcastId, 'failed-new');
  } finally {
    await harness.close();
    await fake.close();
  }
});

test('stream can fall back to a validated template while replacing the session', async () => {
  const fake = await startFakeProvider({
    responses: [fakeCompletion(' \u200B ')],
  });
  const harness = await startRouteServer({ baseUrl: fake.baseUrl });
  try {
    startStreamSession(harness.db, {
      broadcastId: 'old',
      title: 'Old Stream Title',
      game: 'Old Game',
    });
    createTemplate(harness.db, {
      endpoint: 'stream',
      content: 'Welcome back! Stay comfy and enjoy the stream.',
    });

    const response = await postJson(harness, '/api/stream', {
      streamTitle: 'Fallback Stream Title',
      currentGame: 'Fallback Game',
    });
    await assertPlainSuccess(
      response,
      'Welcome back! Stay comfy and enjoy the stream.',
      'fallback',
    );
    const active = getActiveStreamSession(harness.db);
    assert.equal(active.title, 'Fallback Stream Title');
    assert.equal(active.game, 'Fallback Game');
  } finally {
    await harness.close();
    await fake.close();
  }
});

test('greetings generates a reply and renders {username} fallback safely', async () => {
  const fake = await startFakeProvider({
    responses: [
      fakeCompletion('Welcome aboard, Alice!'),
      fakeCompletion(' \u200B '),
      fakeCompletion(' \u200B '),
    ],
  });
  const harness = await startRouteServer({ baseUrl: fake.baseUrl });
  try {
    createTemplate(harness.db, {
      endpoint: 'greetings',
      content: 'Welcome, {username}!',
    });

    const generated = await postJson(harness, '/api/greetings', { username: 'Alice' });
    await assertPlainSuccess(generated, 'Welcome aboard, Alice!', 'generated');

    const fallback = await postJson(harness, '/api/greetings', { username: '$& $1' });
    await assertPlainSuccess(fallback, 'Welcome, $& $1!', 'fallback');
  } finally {
    await harness.close();
    await fake.close();
  }
});

test('autochat selects by weight, avoids the last topic, and records last_used_at', async () => {
  const fixedNowMs = Date.parse('2026-01-01T12:00:00.000Z');
  const fake = await startFakeProvider({
    responses: [
      fakeCompletion('Say !beta for Beta.'),
      fakeCompletion('Say !alpha for Alpha.'),
    ],
  });
  const harness = await startRouteServer({
    baseUrl: fake.baseUrl,
    now: () => fixedNowMs,
    random: () => 0.3,
  });
  try {
    const alpha = addAutochatTopic(harness.db, { title: 'Alpha', weight: 1 });
    const beta = addAutochatTopic(harness.db, { title: 'Beta', weight: 3 });

    const first = await postJson(harness, '/api/autochat', {});
    await assertPlainSuccess(first, 'Say !beta for Beta.', 'generated');

    assert.equal(getAutochatTopic(harness.db, beta.id).lastUsedAt, new Date(fixedNowMs).toISOString());
    assert.equal(getAutochatTopic(harness.db, alpha.id).lastUsedAt, null);
    const prompt = fake.requests[0].body.messages[0].content;
    assert.ok(prompt.includes('Facts for Beta.'));
    assert.ok(!prompt.includes('Facts for Alpha.'));

    const second = await postJson(harness, '/api/autochat', {});
    await assertPlainSuccess(second, 'Say !alpha for Alpha.', 'generated');
    assert.equal(getAutochatTopic(harness.db, alpha.id).lastUsedAt, new Date(fixedNowMs).toISOString());

    const logs = listGenerationLogs(harness.db, { endpoint: 'autochat', limit: 10 });
    assert.deepEqual(
      logs.map((row) => row.topicId),
      [alpha.id, beta.id],
    );
  } finally {
    await harness.close();
    await fake.close();
  }
});

test('autochat uses the selected topic fallback when provider invents references', async () => {
  const fake = await startFakeProvider({
    responses: [
      fakeCompletion('Use !invented at https://invented.test/'),
      fakeCompletion('Still using !invented at https://invented.test/'),
    ],
  });
  const harness = await startRouteServer({ baseUrl: fake.baseUrl });
  try {
    addAutochatTopic(harness.db, { title: 'Alpha' });
    const response = await postJson(harness, '/api/autochat', {});
    await assertPlainSuccess(response, 'Say !alpha for Alpha.', 'fallback');
    assert.equal(fake.requests.length, 2);
  } finally {
    await harness.close();
    await fake.close();
  }
});

test('autochat returns 503 no_autochat_topics when no topic is eligible', async () => {
  const fixedNowMs = Date.parse('2026-01-01T12:00:00.000Z');
  const fake = await startFakeProvider({
    responses: [fakeCompletion('Should not be called')],
  });
  const harness = await startRouteServer({
    baseUrl: fake.baseUrl,
    now: () => fixedNowMs,
    random: () => 0,
  });
  try {
    const empty = await postJson(harness, '/api/autochat', {});
    await assertJsonError(empty, 503, 'no_autochat_topics');

    addAutochatTopic(harness.db, {
      title: 'Cooling',
      cooldownMinutes: 10,
      lastUsedAt: new Date(fixedNowMs - 5 * 60000).toISOString(),
    });
    const cooling = await postJson(harness, '/api/autochat', {});
    await assertJsonError(cooling, 503, 'no_autochat_topics');
    assert.equal(fake.requests.length, 0);
  } finally {
    await harness.close();
    await fake.close();
  }
});

test('character_not_configured is mapped to 503 JSON for all endpoints, never 500', async () => {
  const harness = await startRouteServer({
    dbOptions: { withCharacter: false },
  });
  try {
    addAutochatTopic(harness.db, { title: 'Alpha' });
    const requests = [
      ['/api/chat', { username: 'Viewer', message: 'Hi' }],
      ['/api/stream', { streamTitle: 'Title' }],
      ['/api/greetings', { username: 'Viewer' }],
      ['/api/autochat', {}],
    ];
    for (const [path, body] of requests) {
      const response = await postJson(harness, path, body);
      await assertJsonError(response, 503, 'character_not_configured');
    }
  } finally {
    await harness.close();
  }
});
