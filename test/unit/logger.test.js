import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, redactString } from '../../src/logger.js';

test('redactString hides configured secrets and auth header patterns', () => {
  const secret = 'very-secret-token-value';
  const text = [
    `api key is ${secret}`,
    'Authorization: Bearer another-secret-token',
    'x-api-key: header-secret',
    'X-Admin-Token: admin-secret',
  ].join(' ');

  const redacted = redactString(text, [secret]);
  assert.ok(!redacted.includes(secret));
  assert.ok(!redacted.includes('another-secret-token'));
  assert.ok(!redacted.includes('header-secret'));
  assert.ok(!redacted.includes('admin-secret'));
  assert.match(redacted, /\[REDACTED\]/);
});

test('createLogger redacts secrets in structured fields and error messages', () => {
  const lines = [];
  const logger = createLogger({
    sink: (line) => lines.push(line),
    secrets: ['top-secret-value'],
  });

  logger.info('test_event', {
    note: 'contains top-secret-value',
    nested: { authorization: 'Bearer top-secret-value' },
  });
  logger.error('failure', { error: new Error('failed with top-secret-value') });

  assert.equal(lines.length, 2);
  const combined = lines.join('\n');
  assert.ok(!combined.includes('top-secret-value'));
  assert.match(combined, /\[REDACTED\]/);
  assert.doesNotThrow(() => JSON.parse(lines[0]));
  assert.doesNotThrow(() => JSON.parse(lines[1]));
});
