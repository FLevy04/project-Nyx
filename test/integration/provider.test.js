import test from 'node:test';
import assert from 'node:assert/strict';
import { generateReply } from '../../src/brain/generate.js';
import { requestProfile } from '../../src/providers/openai-compatible.js';
import { requestFromProviders } from '../../src/providers/registry.js';
import { listGenerationLogs } from '../../src/db/repositories/generationLogs.js';
import { createTemplate } from '../../src/db/repositories/templates.js';
import { startFakeProvider } from '../fixtures/fake-provider.js';
import {
  createCaptureLogger,
  createPipelineConfig,
  createPipelineDb,
  fakeCompletion,
} from '../fixtures/pipeline.js';

test('non-2xx provider responses cancel the response body before error', async () => {
  let cancelCount = 0;
  const fakeFetch = async () => ({
    ok: false,
    status: 400,
    body: {
      async cancel() {
        cancelCount += 1;
      },
    },
  });
  await assert.rejects(
    requestProfile({
      profile: {
        name: 'primary',
        endpointUrl: 'http://127.0.0.1:9/v1/chat/completions',
        apiKey: 'test-primary-llm-key',
        model: 'test-model',
        tokenParam: 'max_tokens',
        maxOutputTokens: 100,
        temperature: 0.7,
        attemptTimeoutMs: 500,
        totalBudgetMs: 1000,
      },
      messages: [{ role: 'user', content: 'hi' }],
      deadlineAt: Date.now() + 2000,
      maxChars: 100,
      fetchImpl: fakeFetch,
      now: Date.now,
    }),
    (error) => error.code === 'provider_unavailable' && error.status === 400,
  );
  assert.equal(cancelCount, 1);
});

test('content string returns generated text and logs metadata without secrets or prompts', async () => {
  const fake = await startFakeProvider({ responses: [fakeCompletion('Hello from the model')] });
  const db = createPipelineDb();
  try {
    const { logger, logs } = createCaptureLogger();
    const config = createPipelineConfig(fake.baseUrl);
    const result = await generateReply({
      db,
      config,
      endpoint: 'chat',
      input: { username: 'Viewer', message: 'Hi' },
      logger,
      requestId: 'req-string',
    });

    assert.equal(result.text, 'Hello from the model');
    assert.equal(result.replyKind, 'generated');
    assert.equal(result.provider, 'primary');
    assert.equal(result.model, 'test-model');
    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0].url, '/v1/chat/completions');
    assert.equal(fake.requests[0].body.model, 'test-model');
    assert.equal(fake.requests[0].body.messages[0].role, 'system');
    assert.equal(fake.requests[0].body.messages[1].role, 'user');

    const rows = listGenerationLogs(db, { limit: 10 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].requestId, 'req-string');
    assert.equal(rows[0].endpoint, 'chat');
    assert.equal(rows[0].viewer, 'Viewer');
    assert.equal(rows[0].inputChars, 2);
    assert.equal(rows[0].replyText, 'Hello from the model');
    assert.equal(rows[0].replyKind, 'generated');
    assert.equal(rows[0].provider, 'primary');
    assert.equal(rows[0].model, 'test-model');
    assert.equal(rows[0].errorCode, null);

    const logText = logs.join('\n');
    assert.ok(!logText.includes('test-primary-llm-key'));
    assert.ok(!logText.includes('test-client-api-key'));
    assert.ok(!logText.includes('CORE_PROMPT_SENTINEL'));
    assert.ok(!logText.includes('Hello from the model'));
    assert.ok(logText.includes('provider_attempt'));
    assert.ok(logText.includes('generation_completed'));
  } finally {
    db.close();
    await fake.close();
  }
});

test('content array joins text parts and ignores reasoning parts', async () => {
  const fake = await startFakeProvider({
    responses: [fakeCompletion([
      { type: 'text', text: 'Hello ' },
      { type: 'reasoning', text: 'hidden reasoning' },
      { type: 'text', text: 'world' },
    ])],
  });
  const db = createPipelineDb();
  try {
    const { logger, logs } = createCaptureLogger();
    const config = createPipelineConfig(fake.baseUrl);
    const result = await generateReply({
      db,
      config,
      endpoint: 'chat',
      input: { username: 'Viewer', message: 'Hi' },
      logger,
    });
    assert.equal(result.text, 'Hello world');
    assert.equal(result.replyKind, 'generated');
    assert.ok(!result.text.includes('hidden reasoning'));
    assert.ok(!logs.join('\n').includes('hidden reasoning'));
  } finally {
    db.close();
    await fake.close();
  }
});

test('reasoning-only response is never sent as an answer and falls back safely', async () => {
  const fake = await startFakeProvider({
    responses: [fakeCompletion('', {
      message: { reasoning_content: 'private reasoning text' },
    })],
  });
  const db = createPipelineDb();
  try {
    const { logger } = createCaptureLogger();
    const config = createPipelineConfig(fake.baseUrl);

    await assert.rejects(
      generateReply({
        db,
        config,
        endpoint: 'chat',
        input: { username: 'Viewer', message: 'Hi' },
        logger,
      }),
      (error) => error.code === 'provider_empty_response',
    );
    assert.equal(fake.requests.length, 2);

    createTemplate(db, { endpoint: 'chat', content: 'Safe fallback reply' });
    fake.requests.length = 0;
    const result = await generateReply({
      db,
      config,
      endpoint: 'chat',
      input: { username: 'Viewer', message: 'Hi' },
      logger,
    });
    assert.equal(result.replyKind, 'fallback');
    assert.equal(result.text, 'Safe fallback reply');
    assert.ok(!result.text.includes('private reasoning'));
    assert.equal(result.errorCode, 'provider_empty_response');
  } finally {
    db.close();
    await fake.close();
  }
});

test('content_filter, refusal, and tool-call-only responses are empty failures and are not retried', async () => {
  for (const responseSpec of [
    fakeCompletion('visible text', { finishReason: 'content_filter' }),
    fakeCompletion('', { message: { refusal: 'I cannot help with that.' } }),
    fakeCompletion(null, { finishReason: 'tool_calls', message: { tool_calls: [{ id: 't1', type: 'function' }] } }),
  ]) {
    const fake = await startFakeProvider({ responses: [responseSpec] });
    const db = createPipelineDb();
    try {
      const { logger } = createCaptureLogger();
      const config = createPipelineConfig(fake.baseUrl);
      await assert.rejects(
        generateReply({
          db,
          config,
          endpoint: 'chat',
          input: { username: 'Viewer', message: 'Hi' },
          logger,
        }),
        (error) => error.code === 'provider_empty_response',
      );
      assert.equal(fake.requests.length, 1);
    } finally {
      db.close();
      await fake.close();
    }
  }
});

test('finish_reason length with visible content is shaped and returned within max_chars', async () => {
  const fake = await startFakeProvider({
    responses: [fakeCompletion('A long answer that is partly visible', { finishReason: 'length' })],
  });
  const db = createPipelineDb({ maxChars: { chat: 12 } });
  try {
    const { logger } = createCaptureLogger();
    const config = createPipelineConfig(fake.baseUrl);
    const result = await generateReply({
      db,
      config,
      endpoint: 'chat',
      input: { username: 'Viewer', message: 'Hi' },
      logger,
    });
    assert.equal(result.replyKind, 'generated');
    assert.ok(result.text.length > 0);
    assert.ok([...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(result.text)].length <= 12);
    assert.equal(fake.requests.length, 1);
  } finally {
    db.close();
    await fake.close();
  }
});

test('finish_reason length with empty content is provider_empty_response and not retried', async () => {
  const fake = await startFakeProvider({
    responses: [fakeCompletion('', { finishReason: 'length' })],
  });
  const db = createPipelineDb();
  try {
    const { logger } = createCaptureLogger();
    const config = createPipelineConfig(fake.baseUrl);
    await assert.rejects(
      generateReply({
        db,
        config,
        endpoint: 'chat',
        input: { username: 'Viewer', message: 'Hi' },
        logger,
      }),
      (error) => error.code === 'provider_empty_response',
    );
    assert.equal(fake.requests.length, 1);
  } finally {
    db.close();
    await fake.close();
  }
});

test('whitespace and zero-width content counts as empty', async () => {
  const fake = await startFakeProvider({
    responses: [fakeCompletion(' \u200B\uFEFF\n\t ')],
  });
  const db = createPipelineDb();
  try {
    const { logger } = createCaptureLogger();
    const config = createPipelineConfig(fake.baseUrl);
    await assert.rejects(
      generateReply({
        db,
        config,
        endpoint: 'chat',
        input: { username: 'Viewer', message: 'Hi' },
        logger,
      }),
      (error) => error.code === 'provider_empty_response',
    );
    assert.equal(fake.requests.length, 2);
  } finally {
    db.close();
    await fake.close();
  }
});

test('HTTP 200 with HTML or broken JSON is provider_bad_response', async () => {
  for (const responseSpec of [
    { status: 200, headers: { 'Content-Type': 'text/html' }, rawBody: '<html>not json</html>' },
    { status: 200, rawBody: '{"choices":[' },
  ]) {
    const fake = await startFakeProvider({ responses: [responseSpec] });
    const db = createPipelineDb();
    try {
      const { logger } = createCaptureLogger();
      const config = createPipelineConfig(fake.baseUrl);
      await assert.rejects(
        generateReply({
          db,
          config,
          endpoint: 'chat',
          input: { username: 'Viewer', message: 'Hi' },
          logger,
        }),
        (error) => error.code === 'provider_bad_response',
      );
      assert.equal(fake.requests.length, 1);
    } finally {
      db.close();
      await fake.close();
    }
  }
});

test('401, 403, and 404 are not retried', async () => {
  for (const status of [401, 403, 404]) {
    const fake = await startFakeProvider({
      responses: [{ status, json: { error: { message: 'nope' } } }],
    });
    const db = createPipelineDb();
    try {
      const { logger } = createCaptureLogger();
      const config = createPipelineConfig(fake.baseUrl);
      await assert.rejects(
        generateReply({
          db,
          config,
          endpoint: 'chat',
          input: { username: 'Viewer', message: 'Hi' },
          logger,
        }),
        (error) => error.code === 'provider_unavailable',
      );
      assert.equal(fake.requests.length, 1);
    } finally {
      db.close();
      await fake.close();
    }
  }
});

test('429 and 5xx retry at most once within deadline', async () => {
  const recoverFake = await startFakeProvider({
    responses: [
      { status: 429, json: { error: { message: 'slow down' } } },
      fakeCompletion('Recovered after 429'),
    ],
  });
  const db = createPipelineDb();
  try {
    const { logger } = createCaptureLogger();
    const config = createPipelineConfig(recoverFake.baseUrl);
    const result = await generateReply({
      db,
      config,
      endpoint: 'chat',
      input: { username: 'Viewer', message: 'Hi' },
      logger,
    });
    assert.equal(result.text, 'Recovered after 429');
    assert.equal(recoverFake.requests.length, 2);

    const always500 = await startFakeProvider({
      responses: [{ status: 500, json: { error: { message: 'down' } } }],
    });
    try {
      const config500 = createPipelineConfig(always500.baseUrl);
      await assert.rejects(
        generateReply({
          db,
          config: config500,
          endpoint: 'chat',
          input: { username: 'Viewer', message: 'Hi' },
          logger,
        }),
        (error) => error.code === 'provider_unavailable',
      );
      assert.equal(always500.requests.length, 2);
    } finally {
      await always500.close();
    }
  } finally {
    db.close();
    await recoverFake.close();
  }
});

test('timeout retries once and finishes before the request deadline', async () => {
  const fake = await startFakeProvider({
    responses: [{ delayMs: 300, ...fakeCompletion('too late') }],
  });
  const db = createPipelineDb();
  try {
    const { logger } = createCaptureLogger();
    const config = createPipelineConfig(fake.baseUrl, {
      LLM_ATTEMPT_TIMEOUT_MS: '80',
      LLM_TOTAL_BUDGET_MS: '180',
      REQUEST_DEADLINE_MS: '260',
    });
    const startedAt = Date.now();
    await assert.rejects(
      generateReply({
        db,
        config,
        endpoint: 'chat',
        input: { username: 'Viewer', message: 'Hi' },
        logger,
      }),
      (error) => error.code === 'provider_timeout',
    );
    const elapsed = Date.now() - startedAt;
    assert.equal(fake.requests.length, 2);
    assert.ok(elapsed < 400, `elapsed ${elapsed}ms should stay within layered deadline`);
  } finally {
    db.close();
    await fake.close();
  }
});

test('optional fallback provider is used after primary retries fail', async () => {
  const primary = await startFakeProvider({
    responses: [{ status: 503, json: { error: { message: 'down' } } }],
  });
  const fallback = await startFakeProvider({
    responses: [fakeCompletion('Reply from fallback provider')],
  });
  const db = createPipelineDb();
  try {
    const { logger, logs } = createCaptureLogger();
    const config = createPipelineConfig(primary.baseUrl, {
      LLM_FALLBACK_BASE_URL: fallback.baseUrl,
      LLM_FALLBACK_API_KEY: 'test-fallback-llm-key',
      LLM_FALLBACK_MODEL: 'fallback-model',
    });
    const result = await generateReply({
      db,
      config,
      endpoint: 'chat',
      input: { username: 'Viewer', message: 'Hi' },
      logger,
    });
    assert.equal(result.text, 'Reply from fallback provider');
    assert.equal(result.replyKind, 'generated');
    assert.equal(result.provider, 'fallback');
    assert.equal(result.model, 'fallback-model');
    assert.equal(primary.requests.length, 2);
    assert.equal(fallback.requests.length, 1);
    assert.ok(!logs.join('\n').includes('test-fallback-llm-key'));
  } finally {
    db.close();
    await primary.close();
    await fallback.close();
  }
});

test('permanent primary errors are not retried and fallback runs once', async () => {
  const primary = await startFakeProvider({
    responses: [{ status: 401, json: { error: { message: 'bad key' } } }],
  });
  const fallback = await startFakeProvider({
    responses: [fakeCompletion('Reply from fallback after 401')],
  });
  const db = createPipelineDb();
  try {
    const { logger } = createCaptureLogger();
    const config = createPipelineConfig(primary.baseUrl, {
      LLM_FALLBACK_BASE_URL: fallback.baseUrl,
      LLM_FALLBACK_API_KEY: 'test-fallback-llm-key',
      LLM_FALLBACK_MODEL: 'fallback-model',
    });
    const result = await generateReply({
      db,
      config,
      endpoint: 'chat',
      input: { username: 'Viewer', message: 'Hi' },
      logger,
    });
    assert.equal(result.text, 'Reply from fallback after 401');
    assert.equal(result.provider, 'fallback');
    assert.equal(primary.requests.length, 1);
    assert.equal(fallback.requests.length, 1);
  } finally {
    db.close();
    await primary.close();
    await fallback.close();
  }
});

test('fallback reasoning-only answers are never sent and use a validated fallback', async () => {
  const primary = await startFakeProvider({
    responses: [{ status: 403, json: { error: { message: 'forbidden' } } }],
  });
  const fallback = await startFakeProvider({
    responses: [fakeCompletion('', {
      message: { reasoning_content: 'private fallback reasoning' },
    })],
  });
  const db = createPipelineDb();
  try {
    const { logger, logs } = createCaptureLogger();
    createTemplate(db, { endpoint: 'chat', content: 'Safe template reply' });
    const config = createPipelineConfig(primary.baseUrl, {
      LLM_FALLBACK_BASE_URL: fallback.baseUrl,
      LLM_FALLBACK_API_KEY: 'test-fallback-llm-key',
      LLM_FALLBACK_MODEL: 'fallback-model',
    });
    const result = await generateReply({
      db,
      config,
      endpoint: 'chat',
      input: { username: 'Viewer', message: 'Hi' },
      logger,
    });
    assert.equal(result.replyKind, 'fallback');
    assert.equal(result.text, 'Safe template reply');
    assert.equal(result.errorCode, 'provider_empty_response');
    assert.equal(primary.requests.length, 1);
    assert.equal(fallback.requests.length, 2);
    assert.ok(!result.text.includes('private fallback reasoning'));
    assert.ok(!logs.join('\n').includes('private fallback reasoning'));
  } finally {
    db.close();
    await primary.close();
    await fallback.close();
  }
});

test('fallback provider shares the request deadline and is skipped when no time remains', async () => {
  const config = createPipelineConfig('http://primary.test/v1', {
    LLM_ATTEMPT_TIMEOUT_MS: '800',
    LLM_TOTAL_BUDGET_MS: '800',
    REQUEST_DEADLINE_MS: '1000',
    LLM_FALLBACK_BASE_URL: 'http://fallback.test/v1',
    LLM_FALLBACK_API_KEY: 'test-fallback-llm-key',
    LLM_FALLBACK_MODEL: 'fallback-model',
  });

  let currentTime = 0;
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    if (url.startsWith('http://primary.test/')) {
      currentTime = 850;
      throw new Error('network down');
    }
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify(fakeCompletion('Fallback within remaining deadline').json);
      },
    };
  };

  const result = await requestFromProviders({
    config,
    messages: [{ role: 'user', content: 'Hi' }],
    deadlineAt: 1000,
    maxChars: 100,
    fetchImpl: fakeFetch,
    now: () => currentTime,
  });
  assert.equal(result.text, 'Fallback within remaining deadline');
  assert.equal(result.profile, 'fallback');
  assert.equal(calls.filter((url) => url.startsWith('http://primary.test/')).length, 1);
  assert.equal(calls.filter((url) => url.startsWith('http://fallback.test/')).length, 1);

  currentTime = 0;
  const lateCalls = [];
  const lateFetch = async (url) => {
    lateCalls.push(url);
    currentTime = 1200;
    throw new Error('network down');
  };
  await assert.rejects(
    requestFromProviders({
      config,
      messages: [{ role: 'user', content: 'Hi' }],
      deadlineAt: 1000,
      maxChars: 100,
      fetchImpl: lateFetch,
      now: () => currentTime,
    }),
    (error) => error.code === 'provider_unavailable' || error.code === 'provider_timeout',
  );
  assert.equal(lateCalls.filter((url) => url.startsWith('http://fallback.test/')).length, 0);
});

test('fallback-only configuration works when primary credentials are absent', async () => {
  const fallback = await startFakeProvider({
    responses: [fakeCompletion('Reply from the only configured provider')],
  });
  const db = createPipelineDb();
  try {
    const { logger } = createCaptureLogger();
    const config = createPipelineConfig('', {
      LLM_BASE_URL: '',
      LLM_API_KEY: '',
      LLM_MODEL: '',
      LLM_FALLBACK_BASE_URL: fallback.baseUrl,
      LLM_FALLBACK_API_KEY: 'test-fallback-llm-key',
      LLM_FALLBACK_MODEL: 'fallback-model',
    });
    const result = await generateReply({
      db,
      config,
      endpoint: 'chat',
      input: { username: 'Viewer', message: 'Hi' },
      logger,
    });
    assert.equal(result.text, 'Reply from the only configured provider');
    assert.equal(result.provider, 'fallback');
    assert.equal(fallback.requests.length, 1);
  } finally {
    db.close();
    await fallback.close();
  }
});
