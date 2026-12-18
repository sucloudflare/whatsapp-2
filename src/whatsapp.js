'use strict';

const { EventEmitter } = require('node:events');
const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const QRCode = require('qrcode');
const qrTerminal = require('qrcode-terminal');

class WhatsAppError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Converte uma mensagem do whatsapp-web.js no formato enxuto enviado aos clientes. */
function serializeMessage(msg) {
  return {
    id: msg.id?._serialized ?? null,
    chatId: msg.fromMe ? msg.to : msg.from,
    from: msg.from,
    author: msg.author || null,
    senderName: msg._data?.notifyName || null,
    fromMe: Boolean(msg.fromMe),
    body: msg.body || '',
    type: msg.type,
    timestamp: msg.timestamp,
    hasMedia: Boolean(msg.hasMedia),
    chatName: null,
  };
}

/**
 * Encapsula o whatsapp-web.js. Eventos emitidos:
 *   'state'   -> status atual ({ state, loggedIn, name, wid, reason })
 *   'qr'      -> QR Code como data URL PNG
 *   'message' -> mensagem recebida ou enviada (já serializada)
 * Estados: starting | qr | authenticated | ready | disconnected | auth_failure
 */
class WhatsAppService extends EventEmitter {
  constructor({ config, logger }) {
    super();
    this.config = config;
    this.log = logger.child('wa');
    this.client = null;
    this.qr = null;
    this.stopped = false;
    this.restartAttempts = 0;
    this.restartTimer = null;
    this.status = { state: 'starting', loggedIn: false, name: null, wid: null, reason: null };
  }

  getStatus() {
    return { ...this.status };
  }

  getQr() {
    return this.qr;
  }

  _setStatus(patch) {
    this.status = { state: 'starting', loggedIn: false, name: null, wid: null, reason: null, ...patch };
    if (this.status.state !== 'qr') this.qr = null;
    this.emit('state', this.getStatus());
  }

  async start() {
    this.stopped = false;
    await this._launch();
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    await this._destroyClient();
  }

  _launch() {
    const puppeteer = {
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    };
    if (this.config.chromePath) puppeteer.executablePath = this.config.chromePath;

    const client = new Client({
      authStrategy: new LocalAuth({ dataPath: this.config.sessionDir }),
      puppeteer,
    });
    this.client = client;
    this._setStatus({ state: 'starting' });

    client.on('qr', async (qr) => {
      this.log.info('QR Code gerado. Escaneie com o WhatsApp.');
      qrTerminal.generate(qr, { small: true });
      try {
        const dataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 260 });
        this.qr = dataUrl;
        this._setStatus({ state: 'qr' });
        this.emit('qr', dataUrl);
      } catch (err) {
        this.log.error('Falha ao gerar a imagem do QR Code', { error: err.message });
      }
    });

    client.on('authenticated', () => {
      this.log.info('Autenticado.');
      this._setStatus({ state: 'authenticated' });
    });

    client.on('auth_failure', (reason) => {
      this.log.error('Falha de autenticação', { reason });
      this._setStatus({ state: 'auth_failure', reason: String(reason) });
      this._scheduleRestart('auth_failure');
    });

    client.on('ready', () => {
      this.restartAttempts = 0;
      const info = client.info;
      this.log.info(`Pronto como ${info.pushname}`);
      this._setStatus({ state: 'ready', loggedIn: true, name: info.pushname, wid: info.wid._serialized });
    });

    client.on('disconnected', (reason) => {
      this.log.warn('Desconectado', { reason });
      this._setStatus({ state: 'disconnected', reason: String(reason) });
      this._scheduleRestart('disconnected');
    });

    // message_create dispara para mensagens recebidas E enviadas (inclusive pelo celular).
    client.on('message_create', async (msg) => {
      try {
        if (msg.from === 'status@broadcast' || msg.to === 'status@broadcast') return;
        const payload = serializeMessage(msg);
        if (this.config.ignoreGroups && payload.chatId.endsWith('@g.us')) return;
        try {
          payload.chatName = (await msg.getChat()).name || null;
        } catch {
          /* nome do chat é opcional */
        }
        this.log.debug('mensagem', { chatId: payload.chatId, fromMe: payload.fromMe });
        this.emit('message', payload);
      } catch (err) {
        this.log.warn('Falha ao processar mensagem', { error: err.message });
      }
    });

    return client.initialize().catch((err) => {
      this.log.error('Falha ao iniciar o WhatsApp', { error: err.message });
      this._setStatus({ state: 'disconnected', reason: err.message });
      this._scheduleRestart('init_error');
    });
  }

  _scheduleRestart(reason) {
    if (this.stopped || this.restartTimer) return;
    const delay = Math.min(60_000, 2000 * 2 ** this.restartAttempts);
    this.restartAttempts += 1;
    this.log.warn(`Reiniciando em ${delay / 1000}s`, { reason });
    this.restartTimer = setTimeout(async () => {
      this.restartTimer = null;
      await this._destroyClient();
      if (!this.stopped) this._launch();
    }, delay);
  }

  async _destroyClient() {
    const client = this.client;
    this.client = null;
    if (!client) return;
    try {
      await client.destroy();
    } catch (err) {
      this.log.debug('Erro ao encerrar o navegador', { error: err.message });
    }
  }

  _ensureReady() {
    if (this.status.state !== 'ready' || !this.client) {
      throw new WhatsAppError('NOT_READY', 'O WhatsApp ainda não está conectado.');
    }
  }

  async getChats(limit = 50) {
    this._ensureReady();
    const chats = await this.client.getChats();
    return chats.slice(0, limit).map((c) => ({
      id: c.id._serialized,
      name: c.name || c.id.user,
      isGroup: Boolean(c.isGroup),
      unreadCount: c.unreadCount || 0,
      timestamp: c.timestamp || 0,
      lastMessage: (c.lastMessage?.body || '').slice(0, 120),
    }));
  }

  async getMessages(chatId, limit = 50) {
    this._ensureReady();
    const chat = await this.client.getChatById(chatId);
    const messages = await chat.fetchMessages({ limit });
    return messages.map((m) => ({ ...serializeMessage(m), chatName: chat.name || null }));
  }

  async sendMessage({ to, text, media }) {
    this._ensureReady();
    let target = to;
    if (to.endsWith('@c.us')) {
      // getNumberId resolve variações (ex.: nono dígito de números brasileiros).
      const numberId = await this.client.getNumberId(to.replace('@c.us', ''));
      if (!numberId) throw new WhatsAppError('NOT_REGISTERED', 'Este número não está no WhatsApp.');
      target = numberId._serialized;
    }

    const msg = media
      ? await this.client.sendMessage(target, new MessageMedia(media.mimetype, media.data, media.filename), text ? { caption: text } : {})
      : await this.client.sendMessage(target, text);

    return { id: msg.id._serialized, to: target, timestamp: msg.timestamp };
  }

  async logout() {
    this._ensureReady();
    await this.client.logout();
  }
}

module.exports = { WhatsAppService, WhatsAppError, serializeMessage };
