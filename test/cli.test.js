'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs } = require('../src/cli');

test('parseArgs: padrão é start, com QR de celular ligado', () => {
  const r = parseArgs([]);
  assert.equal(r.command, 'start');
  assert.equal(r.phoneQr, true);
  assert.deepEqual(r.env, {});
  assert.equal(r.error, null);
});

test('parseArgs: --lan e opções com valor', () => {
  const r = parseArgs(['--lan', '--port', '9000', '--data-dir=/tmp/x', '--ignore-groups', '--no-qr']);
  assert.deepEqual(r.env, { HOST: '0.0.0.0', PORT: '9000', DATA_DIR: '/tmp/x', IGNORE_GROUPS: 'true' });
  assert.equal(r.phoneQr, false);
});

test('parseArgs: comandos e atalhos', () => {
  assert.equal(parseArgs(['token']).command, 'token');
  assert.equal(parseArgs(['doctor']).command, 'doctor');
  assert.equal(parseArgs(['help']).help, true);
  assert.equal(parseArgs(['-h']).help, true);
  assert.equal(parseArgs(['--version']).version, true);
});

test('parseArgs: erros claros', () => {
  assert.match(parseArgs(['dance']).error, /Comando desconhecido/);
  assert.match(parseArgs(['--nada']).error, /Opção desconhecida/);
  assert.match(parseArgs(['--port']).error, /precisa de um valor/);
  assert.match(parseArgs(['--port', '--lan']).error, /precisa de um valor/);
});
