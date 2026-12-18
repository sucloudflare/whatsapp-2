'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer, WebSocket } = require('ws');
const { parseCommand } = require('./protocol');
const { safeEqual, TokenBucket, AuthThrottle } = require('./security');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

// Só estes arquivos são servidos (lista fechada = sem path traversal).
const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self' ws: wss:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

const send = (ws, type, payload, replyTo) => {
  if (ws.readyState !== WebSocket.OPEN) return;
  const message = { type, payload };
  if (replyTo) message.replyTo = replyTo;
  ws.send(JSON.stringify(message));
};

/**
 * Servidor HTTP (interface web + /healthz) e WebSocket (/ws) na mesma porta.
 * `wa` é qualquer objeto com a interface do WhatsAppService (facilita os testes).
 */
function createServer({ config, wa, logger }) {
  const log = logger.child('http');
  const wsLog = logger.child('ws');
  const throttle = new AuthThrottle();
  const sessions = new Set();

  const files = new Map();
  for (const [route, [file, type]] of Object.entries(STATIC_FILES)) {
    files.set(route, { body: fs.readFileSync(path.join(PUBLIC_DIR, file)), type });
  }

  // ---------- HTTP ----------
  const httpServer = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      res.writeHead(400, SECURITY_HEADERS);
      return res.end();
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...SECURITY_HEADERS, Allow: 'GET, HEAD' });
      return res.end();
    }

    if (pathname === '/healthz') {
      const body = JSON.stringify({ status: 'ok', whatsapp: wa.getStatus().state });
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }

    const file = files.get(pathname);
    if (!file) {
      res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Não encontrado');
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': file.type,
      'Content-Length': file.body.length,
      'Cache-Control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : file.body);
  });

  // ---------- WebSocket ----------
  const wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: config.wsMaxPayload });

  const clientIp = (req) => {
    if (config.trustProxy) {
      const forwarded = req.headers['x-forwarded-for'];
      if (typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0].trim();
    }
    return req.socket.remoteAddress || 'unknown';
  };

  // Protege contra Cross-Site WebSocket Hijacking: um site qualquer não pode abrir /ws no seu navegador.
  const originAllowed = (req) => {
    const origin = req.headers.origin;
    if (!origin) return true; // clientes que não são navegadores
    if (config.allowedOrigins.length) return config.allowedOrigins.includes(origin);
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  };

  const broadcast = (type, payload) => {
    for (const session of sessions) if (session.authed) send(session.ws, type, payload);
  };

  const onState = (status) => broadcast('STATUS', status);
  const onQr = (data) => broadcast('QR_CODE', { data });
  const onMessage = (message) => broadcast('MESSAGE', message);

  async function handleCommand(session, { action, id, payload }) {
    const { ws } = session;
    switch (action) {
      case 'AUTH': // já autenticado: responde de novo, sem efeito colateral
        return send(ws, 'AUTH_OK', { limits: limits() }, id);
      case 'PING':
        return send(ws, 'PONG', { time: Date.now() }, id);
      case 'GET_CHATS':
        return send(ws, 'CHATS', await wa.getChats(payload.limit), id);
      case 'GET_MESSAGES':
        return send(ws, 'MESSAGES', { chatId: payload.chatId, messages: await wa.getMessages(payload.chatId, payload.limit) }, id);
      case 'SEND_MESSAGE': {
        const result = await wa.sendMessage(payload);
        wsLog.info('Mensagem enviada por cliente remoto', { to: result.to, ip: session.ip });
        return send(ws, 'MSG_SENT', result, id);
      }
      case 'LOGOUT':
        await wa.logout();
        wsLog.info('Logout solicitado por cliente remoto', { ip: session.ip });
        return send(ws, 'LOGGED_OUT', {}, id);
    }
  }

  const limits = () => ({ maxMediaMb: config.maxMediaMb, maxTextLength: config.maxTextLength });

  async function onRawMessage(session, raw) {
    const { ws } = session;
    const parsed = parseCommand(raw, { maxTextLength: config.maxTextLength, maxMediaBytes: config.maxMediaBytes });
    if (!parsed.ok) return send(ws, 'ERROR', parsed.error);
    const { action, id, payload } = parsed.cmd;

    if (!session.authed) {
      if (action !== 'AUTH') {
        send(ws, 'ERROR', { code: 'UNAUTHORIZED', message: 'Autentique-se primeiro.' }, id);
        return ws.close(4401, 'unauthorized');
      }
      if (!safeEqual(payload.token, config.authToken)) {
        throttle.fail(session.ip);
        wsLog.warn('Token inválido', { ip: session.ip });
        send(ws, 'ERROR', { code: 'AUTH_FAILED', message: 'Token inválido.' }, id);
        return ws.close(4401, 'unauthorized');
      }
      throttle.success(session.ip);
      session.authed = true;
      clearTimeout(session.authTimer);
      wsLog.info('Cliente autenticado', { ip: session.ip });
      send(ws, 'AUTH_OK', { limits: limits() }, id);
      send(ws, 'STATUS', wa.getStatus());
      const qr = wa.getQr();
      if (qr) send(ws, 'QR_CODE', { data: qr });
      return;
    }

    if (!session.bucket.take()) {
      return send(ws, 'ERROR', { code: 'RATE_LIMITED', message: 'Muitos comandos. Aguarde um instante.' }, id);
    }

    try {
      await handleCommand(session, parsed.cmd);
    } catch (err) {
      wsLog.warn('Comando falhou', { action, error: err.message });
      send(ws, 'ERROR', { code: err.code || 'COMMAND_FAILED', message: err.message }, id);
    }
  }

  wss.on('connection', (ws, req) => {
    const ip = clientIp(req);

    if (!originAllowed(req)) {
      wsLog.warn('Origem bloqueada', { origin: req.headers.origin, ip });
      return ws.close(4403, 'origin not allowed');
    }
    if (throttle.isLocked(ip)) {
      send(ws, 'ERROR', { code: 'TOO_MANY_ATTEMPTS', message: 'Muitas tentativas. Aguarde um minuto.' });
      return ws.close(4429, 'too many attempts');
    }

    const session = {
      ws,
      ip,
      authed: false,
      alive: true,
      bucket: new TokenBucket(config.rateLimitPerMinute, config.rateLimitPerMinute / 60),
      authTimer: null,
    };
    sessions.add(session);

    session.authTimer = setTimeout(() => {
      if (session.authed) return;
      send(ws, 'ERROR', { code: 'AUTH_TIMEOUT', message: 'Tempo para autenticar esgotado.' });
      ws.close(4401, 'auth timeout');
    }, config.authTimeoutMs);

    ws.on('pong', () => {
      session.alive = true;
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return ws.close(1003, 'binary not supported');
      onRawMessage(session, data.toString()).catch((err) => wsLog.error('Erro inesperado', { error: err.message }));
    });
    ws.on('close', () => {
      clearTimeout(session.authTimer);
      sessions.delete(session);
    });
    ws.on('error', (err) => wsLog.warn('Erro no socket', { error: err.message }));
  });

  // Derruba conexões "fantasma" (cliente sumiu sem fechar).
  const heartbeat = setInterval(() => {
    for (const session of sessions) {
      if (!session.alive) {
        session.ws.terminate();
        continue;
      }
      session.alive = false;
      session.ws.ping();
    }
  }, 30_000);
  heartbeat.unref();

  return {
    httpServer,
    wss,

    start() {
      wa.on('state', onState);
      wa.on('qr', onQr);
      wa.on('message', onMessage);
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(config.port, config.host, () => {
          httpServer.off('error', reject);
          const { address, port } = httpServer.address();
          log.info(`Servidor ouvindo em ${address}:${port}`);
          resolve({ address, port });
        });
      });
    },

    port() {
      return httpServer.address()?.port;
    },

    async stop() {
      clearInterval(heartbeat);
      wa.off('state', onState);
      wa.off('qr', onQr);
      wa.off('message', onMessage);
      for (const session of sessions) session.ws.close(1001, 'server shutting down');
      const killer = setTimeout(() => sessions.forEach((s) => s.ws.terminate()), 1500);
      await new Promise((resolve) => wss.close(resolve));
      clearTimeout(killer);
      await new Promise((resolve) => {
        httpServer.close(resolve);
        httpServer.closeAllConnections?.();
      });
    },
  };
}

module.exports = { createServer };
