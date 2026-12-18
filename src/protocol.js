'use strict';

/**
 * Protocolo WebSocket.
 *   Cliente -> servidor: { action, id?, payload }
 *   Servidor -> cliente: { type, payload, replyTo? }
 * Todo comando recebido passa por parseCommand() antes de tocar no WhatsApp.
 */

const ACTIONS = new Set(['AUTH', 'PING', 'GET_CHATS', 'GET_MESSAGES', 'SEND_MESSAGE', 'LOGOUT']);
const JID_RE = /^\d{5,20}(-\d{5,20})?@(c|g)\.us$/;
const MIME_RE = /^[\w.+-]+\/[\w.+-]+$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const fail = (code, message) => ({ ok: false, error: { code, message } });

/** Converte "+55 (11) 99999-9999" ou um JID válido em "5511999999999@c.us". Retorna null se inválido. */
function normalizeChatId(input) {
  if (typeof input !== 'string') return null;
  const value = input.trim();
  if (JID_RE.test(value)) return value;
  if (!/^\+?[\d\s().-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return null;
  return `${digits}@c.us`;
}

function readLimit(payload, fallback, max) {
  if (payload.limit === undefined) return { value: fallback };
  if (!Number.isInteger(payload.limit) || payload.limit < 1) {
    return { error: fail('INVALID_LIMIT', 'limit deve ser um inteiro positivo.') };
  }
  return { value: Math.min(payload.limit, max) };
}

function parseMedia(media, maxMediaBytes) {
  if (typeof media !== 'object' || media === null || Array.isArray(media)) {
    return { error: fail('INVALID_MEDIA', 'media deve ser um objeto.') };
  }
  const { mimetype, data, filename } = media;
  if (typeof mimetype !== 'string' || mimetype.length > 100 || !MIME_RE.test(mimetype)) {
    return { error: fail('INVALID_MEDIA', 'mimetype inválido.') };
  }
  if (typeof data !== 'string' || data.length === 0 || !BASE64_RE.test(data)) {
    return { error: fail('INVALID_MEDIA', 'data deve ser base64 válido.') };
  }
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  const bytes = Math.floor((data.length * 3) / 4) - padding;
  if (bytes > maxMediaBytes) {
    return { error: fail('MEDIA_TOO_LARGE', `Arquivo maior que ${Math.round(maxMediaBytes / 1048576)} MB.`) };
  }
  if (filename !== undefined && (typeof filename !== 'string' || filename.length > 255)) {
    return { error: fail('INVALID_MEDIA', 'filename inválido.') };
  }
  return { value: { mimetype, data, filename: filename ? filename.replace(/[\\/]/g, '_') : undefined } };
}

/** Valida uma mensagem bruta do cliente. Retorna { ok:true, cmd } ou { ok:false, error }. */
function parseCommand(raw, { maxTextLength = 4096, maxMediaBytes = 16 * 1024 * 1024 } = {}) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return fail('BAD_JSON', 'A mensagem não é um JSON válido.');
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return fail('BAD_REQUEST', 'A mensagem deve ser um objeto JSON.');
  }

  const { action, id, payload = {} } = msg;
  if (typeof action !== 'string' || !ACTIONS.has(action)) {
    return fail('UNKNOWN_ACTION', 'Ação desconhecida.');
  }
  if (id !== undefined && (typeof id !== 'string' || id.length === 0 || id.length > 64)) {
    return fail('BAD_REQUEST', 'id deve ser uma string de até 64 caracteres.');
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return fail('BAD_REQUEST', 'payload deve ser um objeto.');
  }

  switch (action) {
    case 'AUTH':
      if (typeof payload.token !== 'string' || payload.token.length === 0 || payload.token.length > 256) {
        return fail('BAD_REQUEST', 'token é obrigatório.');
      }
      return { ok: true, cmd: { action, id, payload: { token: payload.token } } };

    case 'GET_CHATS': {
      const limit = readLimit(payload, 50, 200);
      if (limit.error) return limit.error;
      return { ok: true, cmd: { action, id, payload: { limit: limit.value } } };
    }

    case 'GET_MESSAGES': {
      const chatId = normalizeChatId(payload.chatId);
      if (!chatId) return fail('INVALID_CHAT', 'chatId inválido.');
      const limit = readLimit(payload, 50, 100);
      if (limit.error) return limit.error;
      return { ok: true, cmd: { action, id, payload: { chatId, limit: limit.value } } };
    }

    case 'SEND_MESSAGE': {
      const to = normalizeChatId(payload.to);
      if (!to) return fail('INVALID_RECIPIENT', 'Destinatário inválido. Use número com DDI (ex: 5511999999999).');

      let text;
      if (payload.text !== undefined) {
        if (typeof payload.text !== 'string') return fail('INVALID_TEXT', 'text deve ser uma string.');
        if (payload.text.length > maxTextLength) {
          return fail('INVALID_TEXT', `Texto maior que ${maxTextLength} caracteres.`);
        }
        text = payload.text.trim() || undefined;
      }

      let media;
      if (payload.media !== undefined) {
        const parsed = parseMedia(payload.media, maxMediaBytes);
        if (parsed.error) return parsed.error;
        media = parsed.value;
      }

      if (!text && !media) return fail('EMPTY_MESSAGE', 'Envie um texto ou um arquivo.');
      return { ok: true, cmd: { action, id, payload: { to, text, media } } };
    }

    default: // PING, LOGOUT
      return { ok: true, cmd: { action, id, payload: {} } };
  }
}

module.exports = { ACTIONS, normalizeChatId, parseCommand };
