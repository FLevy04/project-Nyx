import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseWeightedTopic, selectAutochatTopic } from '../../src/brain/topics.js';
import {
  createAutochatTopic,
  getAutochatTopic,
} from '../../src/db/repositories/autochatTopics.js';
import { createPipelineDb } from '../fixtures/pipeline.js';

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Record<string, any>} overrides
 */
function addTopic(db, overrides = {}) {
  return createAutochatTopic(db, {
    title: overrides.title ?? 'Topic',
    facts: overrides.facts ?? 'Facts with !hello',
    mustInclude: overrides.mustInclude ?? ['!hello'],
    fallbackText: overrides.fallbackText ?? 'Say !hello to join.',
    weight: overrides.weight ?? 1,
    cooldownMinutes: overrides.cooldownMinutes ?? 0,
    lastUsedAt: overrides.lastUsedAt ?? null,
    enabled: overrides.enabled ?? true,
  });
}

test('chooseWeightedTopic selects according to weights and random values', () => {
  const topics = [
    { id: 1, weight: 1, cooldownMinutes: 0, lastUsedAt: null },
    { id: 2, weight: 3, cooldownMinutes: 0, lastUsedAt: null },
    { id: 3, weight: 1, cooldownMinutes: 0, lastUsedAt: null },
  ];
  assert.equal(chooseWeightedTopic(topics, { nowMs: 1000, random: () => 0 }).id, 1);
  assert.equal(chooseWeightedTopic(topics, { nowMs: 1000, random: () => 0.2 }).id, 2);
  assert.equal(chooseWeightedTopic(topics, { nowMs: 1000, random: () => 0.99 }).id, 3);
  assert.equal(chooseWeightedTopic([], { nowMs: 1000, random: () => 0 }), null);
});

test('chooseWeightedTopic respects cooldown and avoids the most recently used topic', () => {
  const nowMs = Date.parse('2026-01-01T12:00:00.000Z');
  const cooling = [
    {
      id: 1,
      weight: 100,
      cooldownMinutes: 10,
      lastUsedAt: '2026-01-01T11:55:00.000Z',
    },
    { id: 2, weight: 1, cooldownMinutes: 10, lastUsedAt: null },
  ];
  assert.equal(chooseWeightedTopic(cooling, { nowMs, random: () => 0 }).id, 2);

  const avoidLast = [
    { id: 1, weight: 10, cooldownMinutes: 0, lastUsedAt: '2026-01-01T11:59:59.000Z' },
    { id: 2, weight: 1, cooldownMinutes: 0, lastUsedAt: null },
  ];
  assert.equal(chooseWeightedTopic(avoidLast, { nowMs, random: () => 0 }).id, 2);

  const single = [
    { id: 1, weight: 1, cooldownMinutes: 0, lastUsedAt: '2026-01-01T11:59:59.000Z' },
  ];
  assert.equal(chooseWeightedTopic(single, { nowMs, random: () => 0 }).id, 1);

  const allCooling = [
    { id: 1, weight: 1, cooldownMinutes: 10, lastUsedAt: '2026-01-01T11:55:00.000Z' },
    { id: 2, weight: 1, cooldownMinutes: 10, lastUsedAt: '2026-01-01T11:59:00.000Z' },
  ];
  assert.equal(chooseWeightedTopic(allCooling, { nowMs, random: () => 0 }), null);

  const zeroWeight = [
    { id: 1, weight: 0, cooldownMinutes: 0, lastUsedAt: null },
  ];
  assert.equal(chooseWeightedTopic(zeroWeight, { nowMs, random: () => 0 }), null);
});

test('selectAutochatTopic marks last_used_at and rotates away from the last topic', () => {
  const db = createPipelineDb();
  try {
    const first = addTopic(db, { title: 'First' });
    const second = addTopic(db, { title: 'Second', weight: 5 });
    const t0 = '2026-01-01T10:00:00.000Z';
    db.prepare('UPDATE autochat_topics SET last_used_at = ? WHERE id = ?').run(t0, first.id);

    const nowMs = Date.parse('2026-01-01T10:05:00.000Z');
    const selected = selectAutochatTopic(db, {
      now: () => nowMs,
      random: () => 0,
    });
    assert.equal(selected.id, second.id);
    assert.equal(getAutochatTopic(db, second.id).lastUsedAt, new Date(nowMs).toISOString());
    assert.equal(getAutochatTopic(db, first.id).lastUsedAt, t0);

    // Next request avoids the newly used topic and returns to the first one.
    const next = selectAutochatTopic(db, {
      now: () => nowMs + 1000,
      random: () => 0,
    });
    assert.equal(next.id, first.id);
    assert.equal(getAutochatTopic(db, first.id).lastUsedAt, new Date(nowMs + 1000).toISOString());
  } finally {
    db.close();
  }
});

test('selectAutochatTopic skips invalid rows and returns null when none are eligible', () => {
  const db = createPipelineDb();
  try {
    assert.equal(selectAutochatTopic(db, { now: () => Date.parse('2026-01-01T10:00:00Z') }), null);

    const valid = addTopic(db, { title: 'Valid' });
    db.prepare(`
      INSERT INTO autochat_topics (
        title, facts, must_include, fallback_text, enabled, weight, cooldown_minutes,
        last_used_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 1, 1, 0, NULL, ?, ?)
    `).run(
      'Broken fallback',
      'Facts with !hello',
      '!hello',
      'Fallback missing its command.',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    );

    const selected = selectAutochatTopic(db, {
      now: () => Date.parse('2026-01-01T10:00:00Z'),
      random: () => 0,
    });
    assert.equal(selected.id, valid.id);
  } finally {
    db.close();
  }
});
