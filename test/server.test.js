'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { loadConfig } = require('../src/config');
const { createLogger } = require('../src/logger');
const { createServer } = require('../src/server');

const TOKEN = 'test-token-0123456789';

class FakeWhatsApp extends EventEmitter {
  constructor() {
    super();
    this.sent = [];
  }
  getStatus() {
    return { state: 'ready', loggedIn: true, name: 'Tester', wid: '1@c.us', reason: null };
  }
  getQr() {
    return null;
  }
  async getChats() {
    return [{ id: '5511999999999@c.us', name: 'Ana', isGroup: false, unreadCount: 0, timestamp: 1, lastMessage: 'oi' }];
  }
  async getMessages(chatId) {
    return [{ id: 'm1', chatId, body: 'olá', fromMe: false, timestamp: 1 }];
  }
  async sendMessage(payload) {
    this.sent.push(payload);
    return { id: 'ABC', to: payload.to, timestamp: 1 };
  }
  async logout() {}
}

async function boot(env = {}) {
  const config = loadConfig({ AUTH_TOKEN: TOKEN, PORT: '0', HOST: '127.0.0.1', ...env });
  const wa = new FakeWhatsApp();
  const server = createServer({ config, wa, logger: createLogger('silent') });
  await server.start();
  return { server, wa, port: server.port() };
}

function connect(port, headers = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
  const queue = [];
  const waiters = [];
  let closeCode = null;
  const closeWaiters = [];

  ws.on('message', (data) => {
    const message = JSON.parse(data.toString());
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });
  ws.on('close', (code) => {
    closeCode = code;
    closeWaiters.splice(0).forEach((resolve) => resolve(code));
  });

  return {
    ws,
    open: () => new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); }),
    next: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((resolve) => waiters.push(resolve))),
    send: (obj) => ws.send(JSON.stringify(obj)),
    closed: () => (closeCode !== null ? Promise.resolve(closeCode) : new Promise((resolve) => closeWaiters.push(resolve))),
  };
}

async function authenticated(port) {
  const c = connect(port);
  await c.open();
  c.send({ action: 'AUTH', id: 'a', payload: { token: TOKEN } });
  assert.equal((await c.next()).type, 'AUTH_OK');
  assert.equal((await c.next()).type, 'STATUS');
  return c;
}

test('HTTP: /healthz, arquivos estáticos e cabeçalhos de segurança', async () => {
  const { server, port } = await boot();
  try {
    const health = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ok', whatsapp: 'ready' });

    const index = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(index.headers.get('x-content-type-options'), 'nosniff');

    assert.equal((await fetch(`http://127.0.0.1:${port}/../package.json`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/nada`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' })).status, 405);
  } finally {
    await server.stop();
  }
});

test('WS: token errado é recusado', async () => {
  const { server, port } = await boot();
  try {
    const c = connect(port);
    await c.open();
    c.send({ action: 'AUTH', id: 'x', payload: { token: 'errado-errado-errado' } });
    const reply = await c.next();
    assert.equal(reply.type, 'ERROR');
    assert.equal(reply.payload.code, 'AUTH_FAILED');
    assert.equal(reply.replyTo, 'x');
    assert.equal(await c.closed(), 4401);
  } finally {
    await server.stop();
  }
});

test('WS: comando antes de autenticar é recusado', async () => {
  const { server, port } = await boot();
  try {
    const c = connect(port);
    await c.open();
    c.send({ action: 'GET_CHATS' });
    assert.equal((await c.next()).payload.code, 'UNAUTHORIZED');
    assert.equal(await c.closed(), 4401);
  } finally {
    await server.stop();
  }
});

test('WS: fluxo completo (chats, mensagens, envio, broadcast)', async () => {
  const { server, wa, port } = await boot();
  try {
    const c = await authenticated(port);

    c.send({ action: 'GET_CHATS', id: '1' });
    const chats = await c.next();
    assert.equal(chats.type, 'CHATS');
    assert.equal(chats.replyTo, '1');
    assert.equal(chats.payload[0].name, 'Ana');

    c.send({ action: 'GET_MESSAGES', id: '2', payload: { chatId: '5511999999999' } });
    const messages = await c.next();
    assert.equal(messages.type, 'MESSAGES');
    assert.equal(messages.payload.chatId, '5511999999999@c.us');

    c.send({ action: 'SEND_MESSAGE', id: '3', payload: { to: '+55 11 99999-9999', text: 'oi' } });
    const sent = await c.next();
    assert.equal(sent.type, 'MSG_SENT');
    assert.equal(wa.sent[0].to, '5511999999999@c.us');
    assert.equal(wa.sent[0].text, 'oi');

    wa.emit('message', { id: 'm2', chatId: '5511999999999@c.us', body: 'resposta', fromMe: false });
    const pushed = await c.next();
    assert.equal(pushed.type, 'MESSAGE');
    assert.equal(pushed.payload.body, 'resposta');

    c.send({ action: 'SEND_MESSAGE', id: '4', payload: { to: 'inválido', text: 'x' } });
    const rejected = await c.next();
    assert.equal(rejected.payload.code, 'INVALID_RECIPIENT');
    c.ws.close();
  } finally {
    await server.stop();
  }
});

test('WS: origem diferente da página é bloqueada', async () => {
  const { server, port } = await boot();
  try {
    const c = connect(port, { Origin: 'http://site-malicioso.example' });
    await c.open();
    assert.equal(await c.closed(), 4403);
  } finally {
    await server.stop();
  }
});

test('WS: origem listada em ALLOWED_ORIGINS é aceita', async () => {
  const { server, port } = await boot({ ALLOWED_ORIGINS: 'https://meu.exemplo' });
  try {
    const c = connect(port, { Origin: 'https://meu.exemplo' });
    await c.open();
    c.send({ action: 'AUTH', payload: { token: TOKEN } });
    assert.equal((await c.next()).type, 'AUTH_OK');
    c.ws.close();
  } finally {
    await server.stop();
  }
});

test('WS: excesso de comandos recebe RATE_LIMITED', async () => {
  const { server, port } = await boot({ RATE_LIMIT_PER_MINUTE: '2' });
  try {
    const c = await authenticated(port);
    for (const id of ['1', '2']) {
      c.send({ action: 'PING', id });
      assert.equal((await c.next()).type, 'PONG');
    }
    c.send({ action: 'PING', id: '3' });
    assert.equal((await c.next()).payload.code, 'RATE_LIMITED');
    c.ws.close();
  } finally {
    await server.stop();
  }
});

test('WS: bloqueia o IP após várias tentativas erradas', async () => {
  const { server, port } = await boot();
  try {
    for (let i = 0; i < 5; i += 1) {
      const c = connect(port);
      await c.open();
      c.send({ action: 'AUTH', payload: { token: 'errado-errado-errado' } });
      await c.next();
      await c.closed();
    }
    const blocked = connect(port);
    await blocked.open();
    assert.equal((await blocked.next()).payload.code, 'TOO_MANY_ATTEMPTS');
    assert.equal(await blocked.closed(), 4429);
  } finally {
    await server.stop();
  }
});
