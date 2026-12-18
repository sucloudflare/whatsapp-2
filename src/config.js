'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MIN_TOKEN_LENGTH = 16;
const truthy = (value) => /^(1|true|yes|on)$/i.test(String(value ?? '').trim());

function readInt(env, name, fallback, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Configuração inválida: ${name}="${raw}" (esperado inteiro entre ${min} e ${max}).`);
  }
  return n;
}

/** Lê e valida as variáveis de ambiente. Recebe `env` para facilitar os testes. */
function loadConfig(env = process.env) {
  const dataDir = path.resolve(env.DATA_DIR || './data');
  const maxMediaMb = readInt(env, 'MAX_MEDIA_MB', 16, 1, 64);
  const maxMediaBytes = maxMediaMb * 1024 * 1024;

  const authToken = (env.AUTH_TOKEN || '').trim() || null;
  if (authToken && authToken.length < MIN_TOKEN_LENGTH) {
    throw new Error(`AUTH_TOKEN muito curto: use pelo menos ${MIN_TOKEN_LENGTH} caracteres.`);
  }

  return Object.freeze({
    host: env.HOST || '127.0.0.1',
    port: readInt(env, 'PORT', 8080, 0, 65535),
    logLevel: (env.LOG_LEVEL || 'info').toLowerCase(),
    dataDir,
    sessionDir: path.join(dataDir, 'session'),
    authToken,
    allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    trustProxy: truthy(env.TRUST_PROXY),
    ignoreGroups: truthy(env.IGNORE_GROUPS),
    chromePath: (env.CHROME_PATH || '').trim() || null,
    maxMediaMb,
    maxMediaBytes,
    maxTextLength: 4096,
    // Base64 ocupa ~4/3 do tamanho original; sobra uma margem para o JSON.
    wsMaxPayload: Math.ceil((maxMediaBytes * 4) / 3) + 128 * 1024,
    rateLimitPerMinute: readInt(env, 'RATE_LIMIT_PER_MINUTE', 60, 1, 10000),
    authTimeoutMs: readInt(env, 'AUTH_TIMEOUT_MS', 10000, 1000, 120000),
  });
}

/**
 * Garante que existe um token de acesso. Prioridade:
 * 1) AUTH_TOKEN do ambiente, 2) arquivo data/auth-token, 3) gera um novo e salva.
 */
function ensureAuthToken(config) {
  if (config.authToken) return { token: config.authToken, generated: false, source: 'env' };

  const file = path.join(config.dataDir, 'auth-token');
  if (fs.existsSync(file)) {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= MIN_TOKEN_LENGTH) return { token: saved, generated: false, source: file };
  }

  const token = crypto.randomBytes(24).toString('base64url');
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(file, token + '\n', { mode: 0o600 });
  return { token, generated: true, source: file };
}

module.exports = { loadConfig, ensureAuthToken, MIN_TOKEN_LENGTH };
