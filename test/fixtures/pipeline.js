import { loadConfig } from '../../src/config.js';
import { openDatabase } from '../../src/db/connection.js';
import { upsertCharacter } from '../../src/db/repositories/character.js';
import { upsertEndpointConfig } from '../../src/db/repositories/endpointConfigs.js';
import { createLogger } from '../../src/logger.js';
import { createTestEnv } from './test-env.js';

export const TEST_CORE_PROMPT = 'CORE_PROMPT_SENTINEL: stay in character and remain safe.';

/**
 * @param {{
 *   maxChars?: Partial<Record<'chat' | 'stream' | 'greetings' | 'autochat', number>>,
 *   withCharacter?: boolean,
 * }} [options]
 */
export function createPipelineDb(options = {}) {
  const db = openDatabase({ dbPath: ':memory:' });
  if (options.withCharacter !== false) {
    upsertCharacter(db, {
      name: 'Test Character',
      corePrompt: TEST_CORE_PROMPT,
      language: 'English',
      styleRules: 'Keep replies concise.',
    });
  }
  const defaults = {
    chat: 200,
    stream: 200,
    greetings: 120,
    autochat: 240,
    ...options.maxChars,
  };
  for (const [endpoint, maxChars] of Object.entries(defaults)) {
    upsertEndpointConfig(db, { endpoint, maxChars, enabled: true });
  }
  return db;
}

/**
 * @param {string} baseUrl
 * @param {Record<string, string>} [overrides]
 */
export function createPipelineConfig(baseUrl, overrides = {}) {
  return loadConfig({
    env: createTestEnv({
      LLM_BASE_URL: baseUrl,
      LLM_ATTEMPT_TIMEOUT_MS: '800',
      LLM_TOTAL_BUDGET_MS: '1500',
      REQUEST_DEADLINE_MS: '2000',
      ...overrides,
    }),
    envFile: null,
  });
}

/**
 * @returns {{ logger: ReturnType<typeof createLogger>, logs: string[] }}
 */
export function createCaptureLogger() {
  const logs = [];
  const logger = createLogger({
    sink: (line) => logs.push(line),
    secrets: ['test-client-api-key', 'test-primary-llm-key', 'test-admin-token', 'test-fallback-llm-key'],
  });
  return { logger, logs };
}

/**
 * Build a fake OpenAI-compatible response specification.
 *
 * @param {unknown} content
 * @param {{ finishReason?: string, message?: Record<string, unknown> }} [options]
 */
export function fakeCompletion(content, options = {}) {
  return {
    json: {
      id: 'fake-completion',
      object: 'chat.completion',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content,
            ...(options.message ?? {}),
          },
          finish_reason: options.finishReason ?? 'stop',
        },
      ],
    },
  };
}
