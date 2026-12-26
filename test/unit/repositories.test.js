import test from 'node:test';
import assert from 'node:assert/strict';
import { createPipelineDb } from '../fixtures/pipeline.js';
import { getCharacter, upsertCharacter } from '../../src/db/repositories/character.js';
import { getSetting, setSetting } from '../../src/db/repositories/settings.js';
import { createLore, listLore, updateLore } from '../../src/db/repositories/lore.js';
import {
  createViewerOverride,
  findMatchingViewerOverride,
  listViewerOverrides,
} from '../../src/db/repositories/viewerOverrides.js';
import { getEndpointConfig, upsertEndpointConfig } from '../../src/db/repositories/endpointConfigs.js';
import { createEndpointRule, listEndpointRules } from '../../src/db/repositories/endpointRules.js';
import { createTemplate, listTemplates } from '../../src/db/repositories/templates.js';
import { createRequiredMention, listRequiredMentions } from '../../src/db/repositories/requiredMentions.js';
import {
  createAutochatTopic,
  markAutochatTopicUsed,
  updateAutochatTopic,
} from '../../src/db/repositories/autochatTopics.js';
import { createGlobalLink, listGlobalLinks } from '../../src/db/repositories/globalLinks.js';
import {
  getActiveStreamSession,
  listStreamSessions,
  startStreamSession,
} from '../../src/db/repositories/streamSessions.js';
import {
  createGenerationLog,
  listGenerationLogs,
  pruneGenerationLogs,
} from '../../src/db/repositories/generationLogs.js';

test('character and settings repositories use prepared statements with validation', () => {
  const db = createPipelineDb();
  try {
    const character = getCharacter(db);
    assert.equal(character.name, 'Test Character');
    upsertCharacter(db, { name: 'Updated', corePrompt: 'Core', language: 'English' });
    assert.equal(getCharacter(db).name, 'Updated');
    assert.throws(() => upsertCharacter(db, { name: '', corePrompt: 'x', language: 'en' }), /name/);

    setSetting(db, 'maxLore', 7);
    assert.equal(getSetting(db, 'maxLore'), 7);
    assert.throws(() => setSetting(db, 'bad key', 1), /Setting key/);
  } finally {
    db.close();
  }
});

test('lore, rules, templates, mentions, and links repositories preserve ordering', () => {
  const db = createPipelineDb();
  try {
    const low = createLore(db, { kind: 'knowledge', keyword: 'alpha', content: 'Low', priority: 1 });
    const high = createLore(db, { kind: 'knowledge', keyword: 'alpha', content: 'High', priority: 10 });
    updateLore(db, low.id, { content: 'Low updated' });
    assert.deepEqual(listLore(db).map((item) => item.id), [high.id, low.id]);

    createEndpointRule(db, { endpoint: 'global', title: 'Global', instruction: 'Global rule', priority: 1 });
    createEndpointRule(db, { endpoint: 'chat', title: 'Chat', instruction: 'Chat rule', priority: 2 });
    assert.equal(listEndpointRules(db, { endpoint: 'global', enabledOnly: true }).length, 1);

    assert.throws(
      () => createTemplate(db, { endpoint: 'chat', content: '   \u200B\uFEFF ' }),
      /visible text/i,
    );
    createTemplate(db, { endpoint: 'chat', content: 'Fallback low', priority: 1 });
    createTemplate(db, { endpoint: 'chat', content: 'Fallback high', priority: 5 });
    assert.deepEqual(
      listTemplates(db, { endpoint: 'chat', enabledOnly: true }).map((item) => item.content),
      ['Fallback high', 'Fallback low'],
    );

    assert.throws(
      () => createRequiredMention(db, {
        endpoint: 'stream',
        label: 'Too long',
        needle: 'x'.repeat(201),
      }),
      /max_chars/i,
    );
    createRequiredMention(db, { endpoint: 'stream', label: 'Links', needle: 'https://example.test' });
    assert.equal(listRequiredMentions(db, { endpoint: 'stream', enabledOnly: true }).length, 1);
    assert.throws(
      () => createTemplate(db, {
        endpoint: 'stream',
        content: 'Fallback without the required link.',
      }),
      /required mention/i,
    );

    // Direct DB edits with invisible-only content are ignored when reading.
    db.prepare(`
      INSERT INTO templates (endpoint, purpose, content, enabled, priority, created_at, updated_at)
      VALUES ('chat', 'fallback', '\u200B', 1, 99, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    `).run();
    assert.equal(listTemplates(db, { endpoint: 'chat', enabledOnly: true }).length, 2);

    assert.throws(() => createGlobalLink(db, { label: 'Bad', url: 'not-a-url' }), /URL/);
    createGlobalLink(db, { label: 'Site', url: 'https://example.test' });
    assert.equal(listGlobalLinks(db, { enabledOnly: true }).length, 1);
  } finally {
    db.close();
  }
});

test('viewer override matching uses user_id before username and is case-insensitive without user_id', () => {
  const db = createPipelineDb();
  try {
    createViewerOverride(db, {
      username: 'Alice',
      userId: 'user-1',
      tonePrompt: 'Warm tone',
    });
    createViewerOverride(db, {
      username: 'Bob',
      tonePrompt: 'Calm tone',
    });

    assert.equal(
      findMatchingViewerOverride(db, { userId: 'user-1', username: 'DifferentName' }).tonePrompt,
      'Warm tone',
    );
    assert.equal(
      findMatchingViewerOverride(db, { userId: 'user-2', username: 'Alice' }),
      null,
    );
    assert.equal(
      findMatchingViewerOverride(db, { username: 'bOb' }).tonePrompt,
      'Calm tone',
    );
    assert.equal(listViewerOverrides(db).length, 2);
    assert.throws(() => createViewerOverride(db, {
      username: 'alice',
      tonePrompt: 'Duplicate',
    }), /UNIQUE/);
  } finally {
    db.close();
  }
});

test('autochat topics round-trip must_include lines and usage metadata', () => {
  const db = createPipelineDb();
  try {
    const topic = createAutochatTopic(db, {
      title: 'Topic',
      facts: 'Facts line with https://example.test',
      mustInclude: ['!hello', 'https://example.test'],
      fallbackText: 'Fallback with !hello at https://example.test',
      weight: 2.5,
      cooldownMinutes: 15,
    });
    assert.deepEqual(topic.mustInclude, ['!hello', 'https://example.test']);
    assert.equal(topic.weight, 2.5);
    assert.equal(topic.cooldownMinutes, 15);

    assert.throws(
      () => createAutochatTopic(db, {
        title: 'Invalid topic',
        facts: 'Facts',
        mustInclude: ['!hello'],
        fallbackText: 'Fallback without its required command',
      }),
      /must_include/i,
    );

    markAutochatTopicUsed(db, topic.id, '2026-01-01T00:00:00.000Z');
    const updated = updateAutochatTopic(db, topic.id, {
      mustInclude: ['!hello'],
      fallbackText: 'Fallback with !hello only',
    });
    assert.deepEqual(updated.mustInclude, ['!hello']);
    assert.equal(updated.lastUsedAt, '2026-01-01T00:00:00.000Z');
  } finally {
    db.close();
  }
});

test('stream session repository keeps only one active session and replaces old state', () => {
  const db = createPipelineDb();
  try {
    const first = startStreamSession(db, {
      broadcastId: 'b1',
      title: 'Old Title',
      game: 'Old Game',
      startedAt: '2026-01-01T00:00:00.000Z',
    });
    const second = startStreamSession(db, {
      broadcastId: 'b2',
      title: 'New Title',
      game: 'New Game',
      startedAt: '2026-01-02T00:00:00.000Z',
    });

    assert.equal(second.active, true);
    assert.equal(getActiveStreamSession(db).id, second.id);
    const all = listStreamSessions(db);
    assert.equal(all.length, 2);
    assert.equal(all.find((item) => item.id === first.id).active, false);
  } finally {
    db.close();
  }
});

test('generation logs are stored and pruned by timestamp', () => {
  const db = createPipelineDb();
  try {
    createGenerationLog(db, {
      requestId: 'req-1',
      endpoint: 'chat',
      viewer: 'Viewer',
      inputChars: 5,
      replyText: 'Hello',
      replyKind: 'generated',
      provider: 'primary',
      model: 'test-model',
      latencyMs: 12,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    createGenerationLog(db, {
      requestId: 'req-2',
      endpoint: 'chat',
      inputChars: 3,
      replyText: null,
      errorCode: 'provider_timeout',
      createdAt: '2026-02-01T00:00:00.000Z',
    });

    assert.equal(listGenerationLogs(db).length, 2);
    assert.equal(pruneGenerationLogs(db, '2026-01-15T00:00:00.000Z'), 1);
    const remaining = listGenerationLogs(db);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].requestId, 'req-2');
  } finally {
    db.close();
  }
});

test('endpoint configs reject invalid max_chars and keep per-endpoint values', () => {
  const db = createPipelineDb();
  try {
    assert.equal(getEndpointConfig(db, 'chat').maxChars, 200);
    assert.throws(() => upsertEndpointConfig(db, { endpoint: 'chat', maxChars: 0 }), /maxChars/);
    upsertEndpointConfig(db, { endpoint: 'chat', maxChars: 50 });
    assert.equal(getEndpointConfig(db, 'chat').maxChars, 50);
  } finally {
    db.close();
  }
});
