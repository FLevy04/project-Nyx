'use strict';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function createLogger(level = 'info') {
  const threshold = LEVELS[level] || LEVELS.info;
  function log(levelName, message, extra) {
    if (LEVELS[levelName] < threshold) return;
    const entry = Object.assign(
      { ts: new Date().toISOString(), level: levelName, message },
      extra || {}
    );
    const line = JSON.stringify(entry) + '\n';
    if (LEVELS[levelName] >= LEVELS.error) {
      process.stderr.write(line);
    } else {
      process.stdout.write(line);
    }
  }
  return {
    debug: (msg, extra) => log('debug', msg, extra),
    info: (msg, extra) => log('info', msg, extra),
    warn: (msg, extra) => log('warn', msg, extra),
    error: (msg, extra) => log('error', msg, extra)
  };
}

module.exports = { createLogger };
