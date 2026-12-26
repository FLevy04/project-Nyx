import { collectSecrets, loadConfig } from './config.js';
import { openDatabase } from './db/connection.js';
import { createLogger } from './logger.js';
import { createServer } from './server.js';

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid configuration.';
    console.error(`Configuration error: ${message}`);
    process.exitCode = 1;
    return;
  }

  const logger = createLogger({
    sink: (line) => console.log(line),
    secrets: collectSecrets(config),
  });

  let db;
  try {
    db = openDatabase({ dbPath: config.dbPath });
  } catch (error) {
    logger.error('database_open_failed', { error });
    process.exitCode = 1;
    return;
  }

  const server = createServer({ config, db, logger });

  server.on('error', (error) => {
    logger.error('server_error', { error });
    try {
      db.close();
    } catch {
      // Ignore close errors during failed startup.
    }
    process.exitCode = 1;
  });

  server.listen(config.port, config.host, () => {
    logger.info('server_started', {
      host: config.host,
      port: config.port,
      apiKeyConfigured: config.apiKeyConfigured,
      adminEnabled: config.adminEnabled,
      llmPrimaryConfigured: config.llmPrimaryConfigured,
      llmFallbackConfigured: config.llmFallbackConfigured,
    });
  });

  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    logger.info('server_stopping', { signal });
    server.close(() => {
      try {
        db.close();
      } catch (error) {
        logger.error('database_close_failed', { error });
      }
      logger.info('server_stopped', {});
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

await main();
