/**
 * Build the health response without exposing secrets or deployment values.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {ReturnType<typeof import('./config.js').loadConfig>} config
 * @returns {{ statusCode: number, body: Record<string, unknown> }}
 */
export function buildHealthResponse(db, config) {
  let databaseOk = false;
  try {
    const row = db.prepare('SELECT 1 AS ok').get();
    databaseOk = Boolean(row && Number(row.ok) === 1);
  } catch {
    databaseOk = false;
  }

  const checks = {
    database: databaseOk ? 'ok' : 'error',
    apiKeyConfigured: config.apiKeyConfigured,
    llmPrimaryConfigured: config.llmPrimaryConfigured,
    llmFallbackConfigured: config.llmFallbackConfigured,
    adminEnabled: config.adminEnabled,
  };
  const ready = databaseOk && config.apiKeyConfigured && config.llmPrimaryConfigured;

  return {
    statusCode: 200,
    body: {
      ok: true,
      status: ready ? 'ready' : 'degraded',
      ready,
      checks,
    },
  };
}
