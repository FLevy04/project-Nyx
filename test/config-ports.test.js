'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig, validate } = require('../src/config');

function load(env) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-ports-'));
  try {
    return loadConfig({ cwd: tmpDir, env, envFile: path.join(tmpDir, '.env') });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('custom distinct backend and admin ports load correctly', () => {
  const cfg = load({
    PORT: '4060',
    ADMIN_PORT: '4061',
    ADMIN_ENABLED: 'true',
    ADMIN_TOKEN: 'x'
  });
  assert.equal(cfg.server.port, 4060);
  assert.equal(cfg.admin.port, 4061);
});

test('same port for backend and enabled admin is rejected', () => {
  assert.throws(
    () => load({ PORT: '4060', ADMIN_PORT: '4060', ADMIN_ENABLED: 'true', ADMIN_TOKEN: 'x' }),
    /Invalid ADMIN_PORT: must differ from PORT/
  );
  const cfg = load({ PORT: '4060', ADMIN_PORT: '4060', ADMIN_ENABLED: 'false' });
  assert.throws(() => {
    const enabled = Object.assign({}, cfg, { admin: Object.assign({}, cfg.admin, { enabled: true }) });
    validate(enabled);
  }, /Invalid ADMIN_PORT: must differ from PORT/);
});

test('invalid port values still throw parse errors', () => {
  for (const value of ['0', '70000', 'abc']) {
    assert.throws(() => load({ PORT: value }), /Invalid server.port/);
    assert.throws(() => load({ ADMIN_PORT: value }), /Invalid admin.port/);
  }
});
