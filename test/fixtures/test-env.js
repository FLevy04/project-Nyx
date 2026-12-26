import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Baseline test environment using placeholder values only.
 *
 * @param {Record<string, string>} [overrides]
 * @returns {Record<string, string>}
 */
export function createTestEnv(overrides = {}) {
  return {
    HOST: '127.0.0.1',
    PORT: '8787',
    DB_PATH: 'data/test-nyx.db',
    API_KEY: 'test-client-api-key',
    ADMIN_TOKEN: 'test-admin-token',
    LLM_BASE_URL: 'http://127.0.0.1:9/v1',
    LLM_API_KEY: 'test-primary-llm-key',
    LLM_MODEL: 'test-model',
    LLM_TOKEN_PARAM: 'max_tokens',
    LLM_MAX_OUTPUT_TOKENS: '400',
    LLM_TEMPERATURE: '0.7',
    LLM_ATTEMPT_TIMEOUT_MS: '6000',
    LLM_TOTAL_BUDGET_MS: '10000',
    REQUEST_DEADLINE_MS: '11000',
    LLM_FALLBACK_BASE_URL: '',
    LLM_FALLBACK_API_KEY: '',
    LLM_FALLBACK_MODEL: '',
    LLM_FALLBACK_TOKEN_PARAM: 'max_tokens',
    ...overrides,
  };
}

/**
 * Create a temporary directory and clean up callback.
 *
 * @param {(directory: string) => Promise<void> | void} callback
 */
export async function withTempDirectory(callback) {
  const directory = mkdtempSync(join(tmpdir(), 'nyx-test-'));
  try {
    await callback(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}
