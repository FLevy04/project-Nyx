'use strict';

const http = require('node:http');
const { loadConfig } = require('./config');
const { openDatabase } = require('./memory/db');
const { createBrain } = require('./core/brain');
const { createEventsRouter } = require('./routes/events');
const { createLogger } = require('./utils/logger');
const { sendJson } = require('./utils/http');

function createServer({ config, db, brain, log }) {
  const events = createEventsRouter({ config, db, brain, log });
  return http.createServer((req, res) => {
    let pathname;
    try {
      pathname = new URL(req.url, `http://${config.server.host}`).pathname;
    } catch {
      sendJson(res, 400, { ok: false, error: { code: 'invalid_url', message: 'Invalid request URL' } });
      return;
    }
    if (req.method === 'GET' && pathname === '/health') {
      events.handleHealth(req, res);
      return;
    }
    if (req.method === 'POST' && pathname === '/events') {
      events.handleEvent(req, res);
      return;
    }
    sendJson(res, 404, { ok: false, error: { code: 'not_found', message: 'Endpoint not found' } });
  });
}

function main(options = {}) {
  const config = options.config || loadConfig(options);
  const log = options.log || createLogger(config.logLevel);
  const db = options.db || openDatabase(config);
  const brain = options.brain || createBrain({ config, db, log });
  const server = createServer({ config, db, brain, log });

  if (!config.providerSettings.quality.apiKey || !config.providerSettings.quality.model) {
    log.warn('quality provider not configured; reactive replies will return 503');
  }

  server.listen(config.server.port, config.server.host, () => {
    log.info('backend listening', { host: config.server.host, port: config.server.port, db: config.db.path });
  });

  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('shutting down', { signal });
    const timer = setTimeout(() => {
      log.error('shutdown timeout reached');
      process.exit(1);
    }, config.server.shutdownTimeoutMs);
    timer.unref();
    server.close(() => {
      clearTimeout(timer);
      db.close();
      process.exit(0);
    });
  }

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  return { config, db, brain, server, shutdown };
}

if (require.main === module) {
  main();
}

module.exports = { createServer, main };
