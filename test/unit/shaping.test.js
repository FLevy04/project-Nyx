import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanText,
  countGraphemes,
  hasVisibleText,
  shapeText,
  splitGraphemes,
} from '../../src/providers/shaping.js';

test('cleanText applies NFKC, removes invisible/control characters, and collapses spaces', () => {
  assert.equal(cleanText('  Ａ\u200BＢ\uFEFF  '), 'AB');
  assert.equal(cleanText('hello\u0000\u0007\t\n\rworld'), 'hello world');
  assert.equal(cleanText(' \u200B\u200C\uFEFF\n\t '), '');
  assert.equal(hasVisibleText(' \u200B\uFEFF '), false);
  assert.equal(cleanText('a\u200Db'), 'ab');
});

test('cleanText preserves emoji ZWJ sequences and variation selectors', () => {
  const family = '👨‍👩‍👧‍👦';
  assert.equal(cleanText(`  ${family}  `), family);
  assert.equal(splitGraphemes(family).length, 1);
  assert.equal(cleanText('❤️'), '❤️');
});

test('shapeText truncates by grapheme without breaking surrogate pairs or ZWJ emoji', () => {
  const repeated = '😀'.repeat(10);
  const shaped = shapeText(repeated, { maxChars: 5 });
  assert.equal(countGraphemes(shaped), 5);
  assert.equal(shaped.isWellFormed(), true);
  assert.ok(shaped.endsWith('…'));

  const family = '👨‍👩‍👧‍👦';
  const mixed = shapeText(`${family}😀😀😀`, { maxChars: 2 });
  assert.equal(countGraphemes(mixed), 2);
  assert.equal(mixed.isWellFormed(), true);
  assert.ok(mixed.startsWith(family));

  assert.equal(shapeText('😀', { maxChars: 1 }), '😀');
  assert.equal(shapeText('   ', { maxChars: 5 }), '');
});

test('shapeText prefers sentence and word boundaries and stays within maxChars', () => {
  const sentence = shapeText('Hello world. This is more text.', { maxChars: 14 });
  assert.ok(countGraphemes(sentence) <= 14);
  assert.ok(sentence.startsWith('Hello world.'));
  assert.ok(sentence.endsWith('…'));

  const words = shapeText('one two three four five', { maxChars: 12 });
  assert.ok(countGraphemes(words) <= 12);
  assert.ok(words.endsWith('…'));
  assert.ok(!words.includes('  '));

  assert.equal(shapeText('abc', { maxChars: 10 }), 'abc');
  assert.equal(shapeText('abc', { maxChars: 0 }), '');
});
