import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractCommands,
  renderFallbackTemplate,
  repairRequiredMentions,
  validateAutochatTopic,
  validateFallbackTemplate,
  validateGeneratedText,
  validateRequiredMentionConfig,
} from '../../src/brain/validators.js';

test('extractCommands only matches standalone !commands', () => {
  assert.deepEqual(
    extractCommands('seru!banget halo! dunia !hello, !buy-item and !!nested'),
    ['!hello', '!buy-item', '!nested'],
  );
});

test('required mentions and fallback usernames are normalized safely', () => {
  assert.equal(validateRequiredMentionConfig({
    needle: '  https://example.test/\u200Blinks  ',
    maxChars: 30,
  }).ok, true);

  const mentionWithSpacing = validateGeneratedText({
    endpoint: 'stream',
    text: 'Welcome! https://example.test/links',
    maxChars: 100,
    requiredMentions: ['  https://example.test/\u200Blinks  '],
  });
  assert.equal(mentionWithSpacing.ok, true);

  const fallbackWithSpacing = validateFallbackTemplate({
    endpoint: 'stream',
    content: 'Welcome! https://example.test/links',
    maxChars: 100,
    requiredMentions: ['https://example.test/\u200Blinks'],
  });
  assert.equal(fallbackWithSpacing.ok, true);

  const repaired = repairRequiredMentions('Welcome!', ['  https://example.test/\u200Blinks '], 100);
  assert.equal(repaired.ok, true);
  assert.ok(repaired.text.includes('https://example.test/links'));

  assert.equal(
    renderFallbackTemplate('Welcome, {username}!', { username: '$& $1' }),
    'Welcome, $& $1!',
  );
});

test('fallback validation rejects whitespace-only and invisible-only templates', () => {
  assert.equal(validateFallbackTemplate({
    endpoint: 'chat',
    content: '   \u200B\uFEFF ',
    maxChars: 100,
  }).ok, false);

  assert.equal(validateFallbackTemplate({
    endpoint: 'chat',
    content: 'Valid fallback.',
    maxChars: 100,
  }).ok, true);
});

test('stream fallback must contain every required mention and fit maxChars', () => {
  const mentions = [{ label: 'Site', needle: 'https://example.test/links' }];
  const missing = validateFallbackTemplate({
    endpoint: 'stream',
    content: 'Welcome to the stream!',
    maxChars: 120,
    requiredMentions: mentions,
  });
  assert.equal(missing.ok, false);
  assert.match(missing.message, /required mention/i);

  const tooLong = validateFallbackTemplate({
    endpoint: 'stream',
    content: 'Welcome! https://example.test/links',
    maxChars: 10,
    requiredMentions: mentions,
  });
  assert.equal(tooLong.ok, false);

  const valid = validateFallbackTemplate({
    endpoint: 'stream',
    content: 'Welcome! https://example.test/links',
    maxChars: 120,
    requiredMentions: mentions,
  });
  assert.equal(valid.ok, true);
});

test('greetings placeholder is allowed only for greetings and rendered safely', () => {
  const greetings = validateFallbackTemplate({
    endpoint: 'greetings',
    content: 'Welcome, {username}!',
    maxChars: 100,
  });
  assert.equal(greetings.ok, true);
  assert.equal(renderFallbackTemplate('Welcome, {username}!', { username: 'Alice' }), 'Welcome, Alice!');

  const chat = validateFallbackTemplate({
    endpoint: 'chat',
    content: 'Welcome, {username}!',
    maxChars: 100,
  });
  assert.equal(chat.ok, false);
});

test('required mention configuration must fit max_chars', () => {
  assert.equal(validateRequiredMentionConfig({ needle: 'hello', maxChars: 5 }).ok, true);
  assert.equal(validateRequiredMentionConfig({ needle: 'hello', maxChars: 4 }).ok, false);
  assert.equal(validateRequiredMentionConfig({ needle: '   ', maxChars: 10 }).ok, false);
});

test('autochat validator enforces must_include and rejects invented commands and URLs', () => {
  const topic = {
    title: 'Community',
    facts: 'Join us at https://example.test/community and say !hello.',
    mustInclude: ['!hello', 'https://example.test/community'],
    fallbackText: 'Come say !hello at https://example.test/community',
  };
  const globalLinks = [{ label: 'Docs', url: 'https://example.test/docs' }];

  assert.equal(validateGeneratedText({
    endpoint: 'autochat',
    text: 'Say !hello and visit https://example.test/community or https://example.test/docs',
    maxChars: 300,
    topic,
    globalLinks,
  }).ok, true);

  const missing = validateGeneratedText({
    endpoint: 'autochat',
    text: 'Say hello and visit https://example.test/community',
    maxChars: 300,
    topic,
    globalLinks,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'required_mention_missing');

  const inventedCommand = validateGeneratedText({
    endpoint: 'autochat',
    text: 'Say !hello at https://example.test/community and !buy',
    maxChars: 300,
    topic,
    globalLinks,
  });
  assert.equal(inventedCommand.ok, false);
  assert.equal(inventedCommand.code, 'unfabricated_reference');
  assert.deepEqual(inventedCommand.unknownCommands, ['!buy']);

  const inventedUrl = validateGeneratedText({
    endpoint: 'autochat',
    text: 'Say !hello at https://example.test/community or https://invented.test/',
    maxChars: 300,
    topic,
    globalLinks,
  });
  assert.equal(inventedUrl.ok, false);
  assert.equal(inventedUrl.code, 'unfabricated_reference');
  assert.deepEqual(inventedUrl.unknownUrls, ['https://invented.test/']);
});

test('autochat topic validation checks fallback text against topic rules', () => {
  const valid = validateAutochatTopic({
    topic: {
      title: 'Topic',
      facts: 'Use !hello at https://example.test',
      mustInclude: ['!hello'],
      fallbackText: 'Please use !hello today.',
    },
  });
  assert.equal(valid.ok, true);

  const missingMustInclude = validateAutochatTopic({
    topic: {
      title: 'Topic',
      facts: 'Use !hello',
      mustInclude: ['!hello'],
      fallbackText: 'Please be nice today.',
    },
  });
  assert.equal(missingMustInclude.ok, false);

  const invented = validateAutochatTopic({
    topic: {
      title: 'Topic',
      facts: 'Use !hello',
      mustInclude: ['!hello'],
      fallbackText: 'Use !hello and !invented.',
    },
  });
  assert.equal(invented.ok, false);
});

test('repairRequiredMentions appends missing mentions only when they fit', () => {
  const fits = repairRequiredMentions('Welcome!', ['https://example.test/links'], 60);
  assert.equal(fits.ok, true);
  assert.ok(fits.text.includes('https://example.test/links'));

  const noFit = repairRequiredMentions('Welcome!', ['https://example.test/links'], 10);
  assert.equal(noFit.ok, false);
  assert.equal(noFit.text, 'Welcome!');
});
