'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig, ensureAuthToken } = require('../src/config');

test('loadConfig usa padrões seguros', () => {
  const config = loadConfig({});
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 8080);
  assert.equal(config.authToken, null);
  assert.deepEqual(config.allowedOrigins, []);
});

test('loadConfig valida valores', () => {
  assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/);
  assert.throws(() => loadConfig({ PORT: '70000' }), /PORT/);
  assert.throws(() => loadConfig({ AUTH_TOKEN: 'curto' }), /AUTH_TOKEN/);
});

test('loadConfig lê origens, booleanos e limites', () => {
  const config = loadConfig({
    ALLOWED_ORIGINS: 'https://a.com, https://b.com',
    TRUST_PROXY: 'true',
    IGNORE_GROUPS: '1',
    MAX_MEDIA_MB: '4',
  });
  assert.deepEqual(config.allowedOrigins, ['https://a.com', 'https://b.com']);
  assert.equal(config.trustProxy, true);
  assert.equal(config.ignoreGroups, true);
  assert.equal(config.maxMediaBytes, 4 * 1024 * 1024);
});

test('ensureAuthToken gera, salva e reutiliza o token', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-mirror-'));
  try {
    const config = loadConfig({ DATA_DIR: dir });
    const first = ensureAuthToken(config);
    assert.equal(first.generated, true);
    assert.ok(first.token.length >= 16);
    const second = ensureAuthToken(config);
    assert.equal(second.generated, false);
    assert.equal(second.token, first.token);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureAuthToken prioriza AUTH_TOKEN do ambiente', () => {
  const config = loadConfig({ AUTH_TOKEN: '0123456789abcdef-token' });
  const result = ensureAuthToken(config);
  assert.equal(result.source, 'env');
  assert.equal(result.generated, false);
});
