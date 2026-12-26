import test from 'node:test';
import assert from 'node:assert/strict';
import { createPipelineDb } from '../fixtures/pipeline.js';
import { createLore } from '../../src/db/repositories/lore.js';
import { setSetting } from '../../src/db/repositories/settings.js';
import {
  matchesLoreKeyword,
  retrieveLore,
  selectLore,
  tokenize,
} from '../../src/brain/retrieval.js';

test('lore keyword matching uses normalization, token boundaries, and multi-word phrases', () => {
  assert.deepEqual(tokenize('Ｄｒａｇｏｎ, Dark Souls!'), ['dragon', 'dark', 'souls']);
  assert.equal(matchesLoreKeyword('I saw a dragon today', 'dragon'), true);
  assert.equal(matchesLoreKeyword('concatenate things', 'cat'), false);
  assert.equal(matchesLoreKeyword('my cat sleeps', 'cat'), true);
  assert.equal(matchesLoreKeyword('I love Dark Souls games', 'dark souls'), true);
  assert.equal(matchesLoreKeyword('darkness and souls', 'dark souls'), false);
  assert.equal(matchesLoreKeyword('macro', 'cat, dragon'), false);
  assert.equal(matchesLoreKeyword('a dragon appears', 'cat, dragon'), true);
});

test('selectLore is deterministic, respects budgets, and never picks random knowledge', () => {
  const rows = [
    { id: 1, kind: 'core', keyword: '', content: 'Core lore', enabled: true, priority: 1, alwaysInclude: false },
    { id: 2, kind: 'knowledge', keyword: 'dragon', content: 'Dragon lore', enabled: true, priority: 5, alwaysInclude: false },
    { id: 3, kind: 'knowledge', keyword: 'dragon', content: 'Second dragon lore', enabled: true, priority: 5, alwaysInclude: false },
    { id: 4, kind: 'knowledge', keyword: 'cat', content: 'Cat lore', enabled: true, priority: 9, alwaysInclude: false },
    { id: 5, kind: 'knowledge', keyword: '', content: 'Always included', enabled: true, priority: 0, alwaysInclude: true },
    { id: 6, kind: 'knowledge', keyword: 'dragon', content: 'Disabled lore', enabled: false, priority: 100, alwaysInclude: false },
  ];

  const noMatch = selectLore({ loreRows: rows, queryText: 'nothing relevant', maxLore: 5, maxContextChars: 500 });
  assert.deepEqual(noMatch.map((row) => row.id), [1, 5]);

  const matched = selectLore({ loreRows: rows, queryText: 'A DRAGON!', maxLore: 3, maxContextChars: 500 });
  // Core/always lore claims the budget first; remaining slots go to matched knowledge.
  assert.deepEqual(matched.map((row) => row.id), [2, 1, 5]);

  const limitedChars = selectLore({ loreRows: rows, queryText: 'dragon', maxLore: 5, maxContextChars: 28 });
  assert.ok(limitedChars.reduce((sum, row) => sum + row.content.length, 0) <= 28);
  assert.ok(limitedChars.some((row) => row.id === 1));
  assert.ok(limitedChars.some((row) => row.id === 5));
  assert.ok(!limitedChars.some((row) => row.id === 6));

  const limitedCount = selectLore({ loreRows: rows, queryText: 'dragon cat', maxLore: 3, maxContextChars: 500 });
  assert.equal(limitedCount.length, 3);
  // Remaining slot goes to the highest-priority matched knowledge (cat=9).
  assert.deepEqual(limitedCount.map((row) => row.id), [4, 1, 5]);
});

test('retrieveLore reads enabled lore and maxLore/maxContextChars from settings', () => {
  const db = createPipelineDb();
  try {
    createLore(db, { kind: 'core', content: 'Core fact' });
    createLore(db, { kind: 'knowledge', keyword: 'alpha', content: 'Alpha fact', priority: 10 });
    createLore(db, { kind: 'knowledge', keyword: 'alpha', content: 'Alpha second fact', priority: 9 });
    createLore(db, { kind: 'knowledge', keyword: 'beta', content: 'Beta fact', priority: 8 });
    createLore(db, { kind: 'knowledge', keyword: 'alpha', content: 'Disabled alpha', priority: 20, enabled: false });
    setSetting(db, 'maxLore', 2);
    setSetting(db, 'maxContextChars', 22);

    const result = retrieveLore(db, { queryText: 'tell me about alpha and beta' });
    // Core lore must be included, then the highest-priority matching entry.
    assert.deepEqual(result.map((row) => row.content), ['Alpha fact', 'Core fact']);
    assert.ok(result.reduce((sum, row) => sum + row.content.length, 0) <= 22);
  } finally {
    db.close();
  }
});
