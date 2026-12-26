import test from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { collectSecrets, loadConfig } from '../../src/config.js';
import { openDatabase } from '../../src/db/connection.js';
import { createLogger } from '../../src/logger.js';
import { createServer } from '../../src/server.js';
import { startFakeProvider } from '../fixtures/fake-provider.js';
import { createTestEnv, withTempDirectory } from '../fixtures/test-env.js';

/**
 * @param {{ [key: string]: string }} overrides
 */
function buildConfig(overrides = {}) {
  return loadConfig({
    env: createTestEnv(overrides),
    envFile: null,
  });
}

/**
 * @param {{
 *   envOverrides?: Record<string, string>,
 *   maxBodyBytes?: number,
 *   extraRoutes?: Array<Record<string, any>>,
 *   db?: import('node:sqlite').DatabaseSync,
 * }} [options]
 */
async function startTestServer(options = {}) {
  const config = buildConfig(options.envOverrides);
  const db = options.db ?? openDatabase({ dbPath: ':memory:' });
  const logs = [];
  const logger = createLogger({
    sink: (line) => logs.push(line),
    secrets: collectSecrets(config),
  });
  const routes = [];
  if (options.extraRoutes) routes.push(...options.extraRoutes);

  const server = createServer({
    config,
    db,
    logger,
    maxBodyBytes: options.maxBodyBytes,
    routes,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const url = `http://127.0.0.1:${address.port}`;

  return {
    url,
    config,
    db,
    logs,
    async close() {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
      try {
        db.close();
      } catch {
        // Ignore duplicate close when a test owns the database.
      }
    },
  };
}

test('health endpoint reports readiness without requiring auth or leaking secrets', async () => {
  const harness = await startTestServer();
  try {
    const response = await fetch(`${harness.url}/api/health`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/json/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const requestIdHeader = response.headers.get('x-nyx-request-id');
    assert.ok(requestIdHeader);

    const raw = await response.text();
    const body = JSON.parse(raw);
    assert.equal(body.ok, true);
    assert.equal(body.status, 'ready');
    assert.equal(body.ready, true);
    assert.equal(body.requestId, requestIdHeader);
    assert.deepEqual(body.checks, {
      database: 'ok',
      apiKeyConfigured: true,
      llmPrimaryConfigured: true,
      llmFallbackConfigured: false,
      adminEnabled: true,
    });

    for (const secret of collectSecrets(harness.config)) {
      assert.ok(!raw.includes(secret));
    }
    for (const deploymentValue of [
      harness.config.llmPrimary.baseUrl,
      harness.config.llmPrimary.endpointUrl,
      harness.config.llmPrimary.model,
      harness.config.dbPath,
    ]) {
      assert.ok(!raw.includes(deploymentValue));
    }
  } finally {
    await harness.close();
  }
});

test('health endpoint reports degraded when credentials are missing', async () => {
  const harness = await startTestServer({
    envOverrides: {
      API_KEY: '',
      LLM_API_KEY: '',
      LLM_MODEL: '',
      ADMIN_TOKEN: '',
    },
  });
  try {
    const response = await fetch(`${harness.url}/api/health`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'degraded');
    assert.equal(body.ready, false);
    assert.equal(body.checks.database, 'ok');
    assert.equal(body.checks.apiKeyConfigured, false);
    assert.equal(body.checks.llmPrimaryConfigured, false);
    assert.equal(body.checks.adminEnabled, false);
  } finally {
    await harness.close();
  }
});

test('API routes require a valid x-api-key before route handling', async () => {
  const harness = await startTestServer();
  try {
    const missing = await fetch(`${harness.url}/api/chat`, { method: 'POST' });
    assert.equal(missing.status, 401);
    const missingBody = await missing.json();
    assert.equal(missingBody.ok, false);
    assert.equal(missingBody.error.code, 'unauthorized');
    assert.equal(missingBody.error.requestId, missing.headers.get('x-nyx-request-id'));

    const wrong = await fetch(`${harness.url}/api/chat`, {
      method: 'POST',
      headers: { 'x-api-key': 'wrong-key' },
    });
    assert.equal(wrong.status, 401);

    // The chat route now exists, so an authenticated request without a JSON
    // body is a validation error rather than not_found.
    const validMissingBody = await fetch(`${harness.url}/api/chat`, {
      method: 'POST',
      headers: { 'x-api-key': harness.config.apiKey },
    });
    assert.equal(validMissingBody.status, 400);
    const validMissingBodyJson = await validMissingBody.json();
    assert.equal(validMissingBodyJson.error.code, 'validation_error');

    const unknown = await fetch(`${harness.url}/api/not-a-route`, {
      method: 'POST',
      headers: { 'x-api-key': harness.config.apiKey },
    });
    assert.equal(unknown.status, 404);
    const unknownBody = await unknown.json();
    assert.equal(unknownBody.error.code, 'not_found');
  } finally {
    await harness.close();
  }
});

test('admin area is completely disabled without ADMIN_TOKEN', async () => {
  const harness = await startTestServer({ envOverrides: { ADMIN_TOKEN: '' } });
  try {
    for (const path of ['/admin', '/admin/', '/admin/admin.js', '/api/admin/health', '/api/admin/character']) {
      const response = await fetch(`${harness.url}${path}`, {
        headers: {
          'x-api-key': harness.config.apiKey,
          'X-Admin-Token': 'anything',
        },
      });
      assert.equal(response.status, 404);
      const body = await response.json();
      assert.equal(body.ok, false);
      assert.equal(body.error.code, 'not_found');
    }
  } finally {
    await harness.close();
  }
});

test('JSON body parser validates content type, syntax, shape, and body limit', async () => {
  let lastBody;
  const harness = await startTestServer({
    maxBodyBytes: 64,
    extraRoutes: [
      {
        method: 'POST',
        path: '/api/test-echo',
        auth: 'api',
        parseJson: true,
        handler({ body, res }) {
          lastBody = body;
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ received: body }));
        },
      },
    ],
  });

  try {
    const authHeaders = {
      'x-api-key': harness.config.apiKey,
      'content-type': 'application/json',
    };

    const ok = await fetch(`${harness.url}/api/test-echo`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ message: 'hello' }),
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { received: { message: 'hello' } });
    assert.deepEqual(lastBody, { message: 'hello' });

    const badJson = await fetch(`${harness.url}/api/test-echo`, {
      method: 'POST',
      headers: authHeaders,
      body: '{broken',
    });
    assert.equal(badJson.status, 400);
    assert.equal((await badJson.json()).error.code, 'validation_error');

    const wrongType = await fetch(`${harness.url}/api/test-echo`, {
      method: 'POST',
      headers: { 'x-api-key': harness.config.apiKey, 'content-type': 'text/plain' },
      body: '{}',
    });
    assert.equal(wrongType.status, 400);
    assert.equal((await wrongType.json()).error.code, 'validation_error');

    const arrayBody = await fetch(`${harness.url}/api/test-echo`, {
      method: 'POST',
      headers: authHeaders,
      body: '[]',
    });
    assert.equal(arrayBody.status, 400);
    assert.equal((await arrayBody.json()).error.code, 'validation_error');

    const tooLarge = await fetch(`${harness.url}/api/test-echo`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ message: 'x'.repeat(200) }),
    });
    assert.equal(tooLarge.status, 413);
    assert.equal((await tooLarge.json()).error.code, 'payload_too_large');

    const unauthenticatedTooLarge = await fetch(`${harness.url}/api/test-echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'x'.repeat(200) }),
    });
    assert.equal(unauthenticatedTooLarge.status, 401);
  } finally {
    await harness.close();
  }
});

test('internal errors return generic JSON and secrets are redacted from logs', async () => {
  const secret = 'test-primary-llm-key';
  const harness = await startTestServer({
    extraRoutes: [
      {
        method: 'GET',
        path: '/api/test-crash',
        auth: 'api',
        parseJson: false,
        handler() {
          throw new Error(`boom with ${secret} Authorization: Bearer ${secret}`);
        },
      },
    ],
  });

  try {
    const response = await fetch(`${harness.url}/api/test-crash`, {
      headers: { 'x-api-key': harness.config.apiKey },
    });
    assert.equal(response.status, 500);
    const raw = await response.text();
    assert.ok(!raw.includes(secret));
    const body = JSON.parse(raw);
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'internal_error');
    assert.equal(body.error.message, 'Internal server error.');
    assert.equal(body.error.requestId, response.headers.get('x-nyx-request-id'));

    const logText = harness.logs.join('\n');
    assert.ok(harness.logs.length >= 2);
    assert.ok(!logText.includes(secret));
    assert.ok(!logText.includes(harness.config.apiKey));
    assert.ok(!logText.includes(harness.config.adminToken));
    assert.match(logText, /\[REDACTED\]/);
  } finally {
    await harness.close();
  }
});

test('server does not write a second JSON error after headers are sent', async () => {
  const harness = await startTestServer({
    extraRoutes: [
      {
        method: 'GET',
        path: '/api/test-partial',
        auth: 'api',
        parseJson: false,
        async handler({ res }) {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.write('partial response');
          await new Promise((resolve) => setTimeout(resolve, 5));
          throw new Error('failure after headers sent');
        },
      },
    ],
  });

  try {
    const outcome = await new Promise((resolve) => {
      const request = httpRequest(
        `${harness.url}/api/test-partial`,
        { headers: { 'x-api-key': harness.config.apiKey } },
        (response) => {
          let body = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => {
            body += chunk;
          });
          response.on('end', () => resolve({ ended: true, body, statusCode: response.statusCode }));
          response.on('aborted', () => resolve({ ended: false, body, statusCode: response.statusCode }));
          response.on('error', (error) => resolve({ ended: false, body, statusCode: response.statusCode, error }));
        },
      );
      request.on('error', (error) => resolve({ ended: false, body: '', error }));
      request.end();
    });

    assert.ok(outcome.statusCode === 200);
    assert.equal(outcome.ended, false);
    assert.equal(outcome.body, 'partial response');
    assert.ok(!outcome.body.includes('internal_error'));
    assert.ok(!outcome.body.includes('{'));
    assert.ok(harness.logs.some((line) => line.includes('request_failed_after_headers')));
  } finally {
    await harness.close();
  }
});

test('fake provider runs offline on a random port and works with normalized config URL', async () => {
  const fake = await startFakeProvider();
  try {
    const config = buildConfig({ LLM_BASE_URL: fake.endpointUrl });
    assert.equal(config.llmPrimary.baseUrl, fake.baseUrl);
    assert.equal(config.llmPrimary.endpointUrl, fake.endpointUrl);

    const response = await fetch(config.llmPrimary.endpointUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.llmPrimary.apiKey}`,
      },
      body: JSON.stringify({
        model: config.llmPrimary.model,
        messages: [{ role: 'user', content: 'ping' }],
      }),
    });
    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.choices[0].message.content, 'fake provider reply');
    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0].url, '/v1/chat/completions');
    assert.equal(fake.requests[0].body.model, 'test-model');
  } finally {
    await fake.close();
  }
});

test('server uses a real temporary database for health readiness', async () => {
  await withTempDirectory(async (directory) => {
    const dbPath = join(directory, 'nyx.db');
    const db = openDatabase({ dbPath });
    const harness = await startTestServer({ db });
    try {
      const response = await fetch(`${harness.url}/api/health`);
      const body = await response.json();
      assert.equal(body.ready, true);
      assert.equal(body.checks.database, 'ok');
    } finally {
      await harness.close();
    }
  });
});
