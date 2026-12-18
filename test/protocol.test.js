'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeChatId, parseCommand } = require('../src/protocol');

test('normalizeChatId aceita números e JIDs válidos', () => {
  assert.equal(normalizeChatId('5511999999999'), '5511999999999@c.us');
  assert.equal(normalizeChatId('+55 (11) 99999-9999'), '5511999999999@c.us');
  assert.equal(normalizeChatId('5511999999999@c.us'), '5511999999999@c.us');
  assert.equal(normalizeChatId('120363025246125486@g.us'), '120363025246125486@g.us');
});

test('normalizeChatId rejeita entradas inválidas', () => {
  for (const bad of ['abc', '123', '1234567890123456', '5511999999999@evil.com', '', undefined, null, 42]) {
    assert.equal(normalizeChatId(bad), null, `deveria rejeitar ${String(bad)}`);
  }
});

test('parseCommand rejeita JSON inválido e ações desconhecidas', () => {
  assert.equal(parseCommand('{oops').error.code, 'BAD_JSON');
  assert.equal(parseCommand('[]').error.code, 'BAD_REQUEST');
  assert.equal(parseCommand(JSON.stringify({ action: 'DROP_TABLES' })).error.code, 'UNKNOWN_ACTION');
  assert.equal(parseCommand(JSON.stringify({ action: 'PING', id: 123 })).error.code, 'BAD_REQUEST');
  assert.equal(parseCommand(JSON.stringify({ action: 'PING', payload: [] })).error.code, 'BAD_REQUEST');
});

test('parseCommand valida AUTH', () => {
  assert.equal(parseCommand(JSON.stringify({ action: 'AUTH', payload: {} })).ok, false);
  const ok = parseCommand(JSON.stringify({ action: 'AUTH', id: '1', payload: { token: 'abc' } }));
  assert.equal(ok.ok, true);
  assert.equal(ok.cmd.payload.token, 'abc');
});

test('parseCommand normaliza SEND_MESSAGE', () => {
  const r = parseCommand(JSON.stringify({ action: 'SEND_MESSAGE', payload: { to: '+55 11 99999-9999', text: '  oi  ' } }));
  assert.equal(r.ok, true);
  assert.equal(r.cmd.payload.to, '5511999999999@c.us');
  assert.equal(r.cmd.payload.text, 'oi');
});

test('parseCommand recusa SEND_MESSAGE inválido', () => {
  const send = (payload) => parseCommand(JSON.stringify({ action: 'SEND_MESSAGE', payload }), { maxTextLength: 10, maxMediaBytes: 8 });
  assert.equal(send({ to: 'x', text: 'oi' }).error.code, 'INVALID_RECIPIENT');
  assert.equal(send({ to: '5511999999999' }).error.code, 'EMPTY_MESSAGE');
  assert.equal(send({ to: '5511999999999', text: '   ' }).error.code, 'EMPTY_MESSAGE');
  assert.equal(send({ to: '5511999999999', text: 'x'.repeat(11) }).error.code, 'INVALID_TEXT');
  assert.equal(send({ to: '5511999999999', media: { mimetype: 'nope', data: 'QQ==' } }).error.code, 'INVALID_MEDIA');
  assert.equal(send({ to: '5511999999999', media: { mimetype: 'image/png', data: '***' } }).error.code, 'INVALID_MEDIA');
  const big = Buffer.alloc(100).toString('base64');
  assert.equal(send({ to: '5511999999999', media: { mimetype: 'image/png', data: big } }).error.code, 'MEDIA_TOO_LARGE');
});

test('parseCommand aceita mídia pequena e limpa o filename', () => {
  const r = parseCommand(JSON.stringify({
    action: 'SEND_MESSAGE',
    payload: { to: '5511999999999', media: { mimetype: 'image/png', data: 'QUJD', filename: '../x/foto.png' } },
  }));
  assert.equal(r.ok, true);
  assert.equal(r.cmd.payload.media.filename, '.._x_foto.png');
});

test('parseCommand aplica limites em GET_CHATS e GET_MESSAGES', () => {
  assert.equal(parseCommand(JSON.stringify({ action: 'GET_CHATS' })).cmd.payload.limit, 50);
  assert.equal(parseCommand(JSON.stringify({ action: 'GET_CHATS', payload: { limit: 9999 } })).cmd.payload.limit, 200);
  assert.equal(parseCommand(JSON.stringify({ action: 'GET_CHATS', payload: { limit: 'x' } })).error.code, 'INVALID_LIMIT');
  assert.equal(parseCommand(JSON.stringify({ action: 'GET_MESSAGES', payload: { chatId: 'zzz' } })).error.code, 'INVALID_CHAT');
});
