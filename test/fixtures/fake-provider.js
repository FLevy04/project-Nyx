import { createServer } from 'node:http';

/**
 * Start an offline OpenAI-compatible fake provider on a random loopback port.
 *
 * @param {{
 *   responses?: Array<{
 *     status?: number,
 *     headers?: Record<string, string>,
 *     json?: unknown,
 *     rawBody?: string,
 *     delayMs?: number,
 *   }>,
 *   handler?: (request: {
 *     method: string,
 *     url: string,
 *     headers: Record<string, string | string[] | undefined>,
 *     rawBody: string,
 *     body: unknown,
 *     index: number,
 *   }) => Promise<{
 *     status?: number,
 *     headers?: Record<string, string>,
 *     json?: unknown,
 *     rawBody?: string,
 *     delayMs?: number,
 *   } | void> | {
 *     status?: number,
 *     headers?: Record<string, string>,
 *     json?: unknown,
 *     rawBody?: string,
 *     delayMs?: number,
 *   } | void,
 * }} [options]
 */
export async function startFakeProvider(options = {}) {
  const requests = [];
  let requestIndex = 0;

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try {
      body = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      body = null;
    }

    const currentIndex = requestIndex;
    requestIndex += 1;
    const record = {
      method: req.method ?? 'GET',
      url: req.url ?? '/',
      headers: req.headers,
      rawBody,
      body,
      index: currentIndex,
    };
    requests.push(record);

    let responseSpec;
    if (options.handler) {
      responseSpec = await options.handler(record);
    } else if (Array.isArray(options.responses) && options.responses.length > 0) {
      responseSpec = options.responses[Math.min(currentIndex, options.responses.length - 1)];
    }

    const spec = responseSpec ?? {
      status: 200,
      json: {
        id: 'fake-completion',
        object: 'chat.completion',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'fake provider reply' },
            finish_reason: 'stop',
          },
        ],
      },
    };

    if (spec.delayMs && spec.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, spec.delayMs));
    }
    if (res.writableEnded || res.destroyed) return;

    const status = spec.status ?? 200;
    const headers = spec.headers ?? {};
    const payload = spec.rawBody !== undefined
      ? spec.rawBody
      : JSON.stringify(spec.json ?? {});

    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      ...headers,
    });
    res.end(payload);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(undefined));
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Fake provider failed to bind a TCP port.');
  }

  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    server,
    url: baseUrl,
    baseUrl: `${baseUrl}/v1`,
    endpointUrl: `${baseUrl}/v1/chat/completions`,
    requests,
    async close() {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    },
  };
}
