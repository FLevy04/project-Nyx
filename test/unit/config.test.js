import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ConfigError,
  DEFAULT_ENV_FILE,
  PROJECT_ROOT,
  collectSecrets,
  loadConfig,
  normalizeProviderUrl,
  parseEnvFile,
  resolveFromProjectRoot,
} from '../../src/config.js';
import { createTestEnv, withTempDirectory } from '../fixtures/test-env.js';

test('loadConfig parses valid configuration and normalizes provider base URL', () => {
  const config = loadConfig({ env: createTestEnv(), envFile: null });

  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 8787);
  assert.equal(config.dbPath, resolve(PROJECT_ROOT, 'data/test-nyx.db'));
  assert.equal(config.llmPrimary.baseUrl, 'http://127.0.0.1:9/v1');
  assert.equal(config.llmPrimary.endpointUrl, 'http://127.0.0.1:9/v1/chat/completions');
  assert.equal(config.llmPrimary.maxOutputTokens, 400);
  assert.equal(config.llmPrimary.temperature, 0.7);
  assert.equal(config.llmPrimary.attemptTimeoutMs, 6000);
  assert.equal(config.llmPrimary.totalBudgetMs, 10000);
  assert.equal(config.requestDeadlineMs, 11000);
  assert.equal(config.llmFallback, null);
  assert.equal(config.apiKeyConfigured, true);
  assert.equal(config.adminEnabled, true);
  assert.equal(config.llmPrimaryConfigured, true);
  assert.equal(config.llmFallbackConfigured, false);
});

test('normalizeProviderUrl accepts full endpoint and strips trailing slashes', () => {
  assert.deepEqual(
    normalizeProviderUrl('https://provider.test/v1/chat/completions/', 'LLM_BASE_URL'),
    {
      baseUrl: 'https://provider.test/v1',
      endpointUrl: 'https://provider.test/v1/chat/completions',
    },
  );
  assert.deepEqual(
    normalizeProviderUrl('https://provider.test/v1///', 'LLM_BASE_URL'),
    {
      baseUrl: 'https://provider.test/v1',
      endpointUrl: 'https://provider.test/v1/chat/completions',
    },
  );
  assert.deepEqual(
    normalizeProviderUrl('http://127.0.0.1:9000', 'LLM_BASE_URL'),
    {
      baseUrl: 'http://127.0.0.1:9000',
      endpointUrl: 'http://127.0.0.1:9000/chat/completions',
    },
  );
});

test('missing LLM credentials make readiness false instead of crashing', () => {
  const config = loadConfig({
    env: createTestEnv({
      LLM_API_KEY: '',
      LLM_MODEL: '',
    }),
    envFile: null,
  });

  assert.equal(config.llmPrimaryConfigured, false);
  assert.equal(config.llmPrimary.apiKey, '');
  assert.equal(config.llmPrimary.model, '');
  assert.equal(config.llmFallbackConfigured, false);
});

test('blank API_KEY is allowed on loopback but not on non-loopback host', () => {
  const loopback = loadConfig({
    env: createTestEnv({ HOST: '::1', API_KEY: '' }),
    envFile: null,
  });
  assert.equal(loopback.apiKeyConfigured, false);

  assert.throws(
    () => loadConfig({ env: createTestEnv({ HOST: '0.0.0.0', API_KEY: '' }), envFile: null }),
    (error) => error instanceof ConfigError && /API_KEY is required/.test(error.message),
  );
});

test('admin panel remains disabled without ADMIN_TOKEN', () => {
  const config = loadConfig({
    env: createTestEnv({ ADMIN_TOKEN: '' }),
    envFile: null,
  });
  assert.equal(config.adminEnabled, false);
});

test('optional fallback provider requires complete settings when partially configured', () => {
  const configured = loadConfig({
    env: createTestEnv({
      LLM_FALLBACK_BASE_URL: 'https://fallback.test/v1/chat/completions',
      LLM_FALLBACK_API_KEY: 'test-fallback-key',
      LLM_FALLBACK_MODEL: 'fallback-model',
      LLM_FALLBACK_TOKEN_PARAM: 'max_completion_tokens',
    }),
    envFile: null,
  });

  assert.equal(configured.llmFallbackConfigured, true);
  assert.equal(configured.llmFallback.endpointUrl, 'https://fallback.test/v1/chat/completions');
  assert.equal(configured.llmFallback.tokenParam, 'max_completion_tokens');

  assert.throws(
    () => loadConfig({
      env: createTestEnv({
        LLM_FALLBACK_BASE_URL: 'https://fallback.test/v1',
        LLM_FALLBACK_API_KEY: '',
        LLM_FALLBACK_MODEL: 'fallback-model',
      }),
      envFile: null,
    }),
    (error) => error instanceof ConfigError && /LLM_FALLBACK_API_KEY/.test(error.message),
  );
});

test('invalid numeric, URL, and deadline values fail with clear messages', () => {
  const cases = [
    [{ PORT: 'not-a-port' }, /PORT must be an integer/],
    [{ PORT: '0' }, /PORT must be an integer between 1 and 65535/],
    [{ LLM_MAX_OUTPUT_TOKENS: '0' }, /LLM_MAX_OUTPUT_TOKENS/],
    [{ LLM_TEMPERATURE: '3' }, /LLM_TEMPERATURE/],
    [{ LLM_ATTEMPT_TIMEOUT_MS: '12000' }, /LLM_ATTEMPT_TIMEOUT_MS must not exceed/],
    [{ LLM_TOTAL_BUDGET_MS: '12000', REQUEST_DEADLINE_MS: '11000' }, /LLM_TOTAL_BUDGET_MS must not exceed/],
    [{ LLM_BASE_URL: 'not a url' }, /LLM_BASE_URL must be a valid/],
    [{ LLM_BASE_URL: 'ftp://provider.test/v1' }, /LLM_BASE_URL must use http or https/],
    [{ LLM_BASE_URL: 'https://user:secret-value@provider.test/v1' }, /must not contain credentials/],
    [{ LLM_BASE_URL: 'https://provider.test/v1?token=secret-value' }, /must not contain a query string/],
    [{ LLM_TOKEN_PARAM: 'bad param' }, /LLM_TOKEN_PARAM/],
  ];

  for (const [overrides, pattern] of cases) {
    assert.throws(
      () => loadConfig({ env: createTestEnv(overrides), envFile: null }),
      (error) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, pattern);
        assert.ok(!error.message.includes('secret-value'));
        return true;
      },
    );
  }
});

test('required deployment fields are enforced', () => {
  assert.throws(
    () => loadConfig({ env: createTestEnv({ HOST: '' }), envFile: null }),
    /HOST is required/,
  );
  assert.throws(
    () => loadConfig({ env: createTestEnv({ PORT: '' }), envFile: null }),
    /PORT is required/,
  );
  assert.throws(
    () => loadConfig({ env: createTestEnv({ DB_PATH: '' }), envFile: null }),
    /DB_PATH is required/,
  );
});

test('parseEnvFile handles comments, quotes, and export prefixes', () => {
  const parsed = parseEnvFile([
    '# comment',
    'HOST=127.0.0.1',
    'export PORT=8787',
    'DOUBLE="line one\\nline two"',
    "SINGLE='literal # value'",
    'INLINE=value # trailing comment',
  ].join('\n'));

  assert.deepEqual(parsed, {
    HOST: '127.0.0.1',
    PORT: '8787',
    DOUBLE: 'line one\nline two',
    SINGLE: 'literal # value',
    INLINE: 'value',
  });
});

test('loadConfig reads an env file and lets process env override it', async () => {
  await withTempDirectory(async (directory) => {
    const envFilePath = join(directory, 'deployment.env');
    writeFileSync(envFilePath, [
      'HOST=127.0.0.1',
      'PORT=9001',
      'DB_PATH=data/from-file.db',
      'API_KEY=file-api-key',
      'LLM_BASE_URL=https://provider.test/v1',
      'LLM_API_KEY=file-llm-key',
      'LLM_MODEL=file-model',
    ].join('\n'));

    const config = loadConfig({
      envFile: envFilePath,
      env: { PORT: '9002' },
    });

    assert.equal(config.port, 9002);
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.dbPath, resolve(PROJECT_ROOT, 'data/from-file.db'));
    assert.equal(config.apiKey, 'file-api-key');
  });
});

test('default env path and relative DB_PATH resolve against project root, not cwd', async () => {
  assert.equal(DEFAULT_ENV_FILE, resolve(PROJECT_ROOT, '.env'));
  assert.equal(resolveFromProjectRoot('data/nyx.db'), resolve(PROJECT_ROOT, 'data/nyx.db'));
  assert.equal(resolveFromProjectRoot(':memory:'), ':memory:');

  const absoluteDbPath = resolve(PROJECT_ROOT, 'somewhere', 'custom.db');
  assert.equal(resolveFromProjectRoot(absoluteDbPath), absoluteDbPath);

  const originalCwd = process.cwd();
  await withTempDirectory(async (directory) => {
    const relativeDb = 'nested/runtime.db';
    try {
      process.chdir(directory);
      const config = loadConfig({
        env: createTestEnv({ DB_PATH: relativeDb }),
        envFile: null,
      });
      assert.equal(config.dbPath, resolve(PROJECT_ROOT, relativeDb));

      const memoryConfig = loadConfig({
        env: createTestEnv({ DB_PATH: ':memory:' }),
        envFile: null,
      });
      assert.equal(memoryConfig.dbPath, ':memory:');

      const absoluteConfig = loadConfig({
        env: createTestEnv({ DB_PATH: absoluteDbPath }),
        envFile: null,
      });
      assert.equal(absoluteConfig.dbPath, absoluteDbPath);
    } finally {
      process.chdir(originalCwd);
    }
  });
});

test('collectSecrets returns only configured non-empty secrets', () => {
  const config = loadConfig({
    env: createTestEnv({
      API_KEY: 'collect-api-key',
      ADMIN_TOKEN: '',
      LLM_FALLBACK_BASE_URL: 'https://fallback.test/v1',
      LLM_FALLBACK_API_KEY: 'collect-fallback-key',
      LLM_FALLBACK_MODEL: 'fallback-model',
    }),
    envFile: null,
  });

  const secrets = collectSecrets(config);
  assert.deepEqual(secrets.sort(), ['collect-api-key', 'collect-fallback-key', 'test-primary-llm-key'].sort());
});
