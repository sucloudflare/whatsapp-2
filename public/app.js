'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const TOKEN_KEY = 'wa-mirror-token';
  const REQUEST_TIMEOUT_MS = 20000;

  const S = {
    ws: null,
    authed: false,
    halt: false,          // true = não reconectar (token inválido, origem bloqueada...)
    signedOut: false,
    retry: 0,
    retryTimer: null,
    status: { state: 'disconnected' },
    limits: { maxMediaMb: 16, maxTextLength: 4096 },
    chats: [],
    active: null,
    messages: new Map(),  // chatId -> mensagens
    pending: new Map(),   // id da requisição -> { resolve, reject, timer }
    seq: 0,
    attachment: null,
  };

  const STATUS_LABELS = {
    starting: 'Iniciando',
    qr: 'Aguardando QR Code',
    authenticated: 'Autenticando',
    ready: 'Conectado',
    disconnected: 'WhatsApp desconectado',
    auth_failure: 'Falha na autenticação',
  };

  // ---------- utilidades de interface ----------
  function toast(message, kind = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${kind === 'error' ? 'error' : ''}`;
    el.textContent = message;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), 5000);
  }

  function showLogin(message) {
    $('#app').hidden = true;
    $('#login').hidden = false;
    if (message) $('#login-error').textContent = message;
    $('#token').focus();
  }

  function showApp() {
    $('#login').hidden = true;
    $('#app').hidden = false;
    $('#login-error').textContent = '';
  }

  const formatTime = (ts) =>
    ts ? new Date(ts * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';

  const userPart = (id) => String(id).split('@')[0];

  function chatName(id) {
    return S.chats.find((c) => c.id === id)?.name || userPart(id);
  }

  // ---------- comunicação ----------
  function request(action, payload = {}) {
    return new Promise((resolve, reject) => {
      if (!S.ws || S.ws.readyState !== WebSocket.OPEN) {
        return reject(new Error('Sem conexão com o servidor.'));
      }
      const id = String(++S.seq);
      const timer = setTimeout(() => {
        S.pending.delete(id);
        reject(new Error('O servidor demorou para responder.'));
      }, REQUEST_TIMEOUT_MS);
      S.pending.set(id, { resolve, reject, timer });
      S.ws.send(JSON.stringify({ action, id, payload }));
    });
  }

  function rejectAllPending(reason) {
    for (const { reject, timer } of S.pending.values()) {
      clearTimeout(timer);
      reject(new Error(reason));
    }
    S.pending.clear();
  }

  function connect() {
    clearTimeout(S.retryTimer);
    const token = sessionStorage.getItem(TOKEN_KEY);
    if (!token) return showLogin();

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    S.ws = ws;

    ws.onopen = async () => {
      try {
        const reply = await request('AUTH', { token });
        S.authed = true;
        S.retry = 0;
        S.limits = reply.payload.limits;
        showApp();
        renderStatus();
      } catch (err) {
        if (err.code === 'AUTH_FAILED') {
          S.halt = true;
          sessionStorage.removeItem(TOKEN_KEY);
          showLogin('Token inválido. Confira o valor em data/auth-token ou no .env.');
        } else if (!S.halt) {
          toast(err.message, 'error');
        }
      }
    };

    ws.onmessage = (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      onServerMessage(message);
    };

    ws.onclose = (event) => {
      rejectAllPending('Conexão perdida.');
      S.authed = false;
      renderStatus();
      if (S.ws !== ws) return;
      if (event.code === 4403) { S.halt = true; showLogin('Origem não permitida pelo servidor.'); }
      if (event.code === 4429) { S.halt = true; showLogin('Muitas tentativas. Aguarde um minuto e tente de novo.'); }
      if (event.code === 4401 && !S.signedOut && $('#login').hidden) { S.halt = true; showLogin('Sessão recusada pelo servidor.'); }
      if (S.halt || S.signedOut) return;
      const delay = Math.min(15000, 1000 * 2 ** S.retry++);
      S.retryTimer = setTimeout(connect, delay);
    };
  }

  function onServerMessage({ type, payload, replyTo }) {
    if (replyTo && S.pending.has(replyTo)) {
      const { resolve, reject, timer } = S.pending.get(replyTo);
      S.pending.delete(replyTo);
      clearTimeout(timer);
      if (type === 'ERROR') reject(Object.assign(new Error(payload.message), { code: payload.code }));
      else resolve({ type, payload });
      return;
    }

    switch (type) {
      case 'STATUS':
        S.status = payload;
        renderStatus();
        if (payload.state === 'ready') loadChats();
        break;
      case 'QR_CODE':
        if (typeof payload.data === 'string' && payload.data.startsWith('data:image/png;base64,')) {
          $('#qr-img').src = payload.data;
        }
        break;
      case 'MESSAGE':
        onIncomingMessage(payload);
        break;
      case 'ERROR':
        if (payload.code === 'TOO_MANY_ATTEMPTS') S.halt = true;
        else toast(payload.message, 'error');
        break;
    }
  }

  // ---------- renderização ----------
  function renderStatus() {
    const pill = $('#status-pill');
    let state = S.status.state;
    let label;
    if (!S.authed) {
      state = S.halt ? 'offline' : 'reconnecting';
      label = S.halt ? 'Offline' : 'Reconectando';
    } else if (state === 'ready') {
      label = S.status.name ? `Conectado: ${S.status.name}` : 'Conectado';
    } else {
      label = STATUS_LABELS[state] || state;
    }
    pill.dataset.state = state;
    pill.textContent = label;

    const showQr = S.authed && S.status.state === 'qr';
    $('#qr-card').hidden = !showQr;
    $('#app').classList.toggle('show-qr', showQr);
    $('#empty').hidden = showQr || Boolean(S.active);
    $('#chat-view').hidden = showQr || !S.active;
  }

  function renderChats() {
    const query = $('#chat-filter').value.trim().toLowerCase();
    const list = $('#chat-list');
    list.replaceChildren();

    for (const chat of S.chats) {
      if (query && !chat.name.toLowerCase().includes(query)) continue;

      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `chat-item${chat.id === S.active ? ' active' : ''}`;

      const name = document.createElement('span');
      name.className = 'chat-name';
      name.textContent = chat.name;

      const time = document.createElement('span');
      time.className = 'chat-time';
      time.textContent = formatTime(chat.timestamp);

      const preview = document.createElement('span');
      preview.className = 'chat-preview';
      preview.textContent = chat.lastMessage || '';

      button.append(name, time, preview);
      if (chat.unreadCount > 0) {
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = String(chat.unreadCount);
        button.append(badge);
      }
      button.addEventListener('click', () => openChat(chat.id));
      item.appendChild(button);
      list.appendChild(item);
    }
  }

  function renderMessages() {
    const box = $('#messages');
    box.replaceChildren();
    for (const m of S.messages.get(S.active) || []) {
      const bubble = document.createElement('div');
      bubble.className = `msg ${m.fromMe ? 'out' : 'in'}`;

      if (!m.fromMe && m.author) {
        const author = document.createElement('div');
        author.className = 'msg-author';
        author.textContent = m.senderName || userPart(m.author);
        bubble.appendChild(author);
      }
      if (m.hasMedia) {
        const media = document.createElement('div');
        media.className = 'msg-media';
        media.textContent = 'Mídia recebida (visualize no celular)';
        bubble.appendChild(media);
      }
      if (m.body) {
        const body = document.createElement('div');
        body.className = 'msg-body';
        body.textContent = m.body; // textContent: nunca interpreta HTML recebido
        bubble.appendChild(body);
      }
      const time = document.createElement('span');
      time.className = 'msg-time';
      time.textContent = formatTime(m.timestamp);
      bubble.appendChild(time);
      box.appendChild(bubble);
    }
    box.scrollTop = box.scrollHeight;
  }

  function renderAttachment() {
    $('#attachment').hidden = !S.attachment;
    $('#attachment-name').textContent = S.attachment ? S.attachment.filename : '';
  }

  // ---------- dados ----------
  async function loadChats() {
    try {
      const reply = await request('GET_CHATS', { limit: 60 });
      S.chats = reply.payload;
      renderChats();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function openChat(chatId) {
    S.active = chatId;
    const chat = S.chats.find((c) => c.id === chatId);
    if (chat) chat.unreadCount = 0;
    $('#chat-title').textContent = chatName(chatId);
    $('#app').classList.add('chat-open');
    renderStatus();
    renderChats();
    try {
      const reply = await request('GET_MESSAGES', { chatId, limit: 50 });
      S.messages.set(chatId, reply.payload.messages);
    } catch {
      S.messages.set(chatId, S.messages.get(chatId) || []); // conversa nova: ainda sem histórico
    }
    if (S.active === chatId) renderMessages();
  }

  function onIncomingMessage(m) {
    const list = S.messages.get(m.chatId);
    if (list && !list.some((x) => x.id === m.id)) list.push(m);

    let chat = S.chats.find((c) => c.id === m.chatId);
    if (!chat) {
      chat = { id: m.chatId, name: m.chatName || m.senderName || userPart(m.chatId), isGroup: m.chatId.endsWith('@g.us'), unreadCount: 0, timestamp: 0, lastMessage: '' };
      S.chats.unshift(chat);
    }
    chat.lastMessage = m.body || (m.hasMedia ? 'Mídia' : '');
    chat.timestamp = m.timestamp;
    if (!m.fromMe && m.chatId !== S.active) chat.unreadCount += 1;
    S.chats.sort((a, b) => b.timestamp - a.timestamp);
    renderChats();
    if (m.chatId === S.active) renderMessages();
  }

  // ---------- ações do usuário ----------
  $('#login-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const token = $('#token').value.trim();
    if (!token) return;
    sessionStorage.setItem(TOKEN_KEY, token);
    $('#token').value = '';
    S.halt = false;
    S.signedOut = false;
    S.retry = 0;
    $('#login-error').textContent = '';
    connect();
  });

  $('#btn-signout').addEventListener('click', () => {
    S.signedOut = true;
    sessionStorage.removeItem(TOKEN_KEY);
    S.ws?.close();
    S.chats = [];
    S.active = null;
    S.messages.clear();
    showLogin();
  });

  $('#btn-wa-logout').addEventListener('click', async () => {
    if (!window.confirm('Desconectar o WhatsApp deste servidor? Você precisará ler um novo QR Code.')) return;
    try {
      await request('LOGOUT');
      toast('WhatsApp desconectado.');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('#chat-filter').addEventListener('input', renderChats);

  $('#new-chat-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const raw = $('#new-chat-input').value.trim();
    const digits = raw.replace(/\D/g, '');
    const id = raw.includes('@') ? raw : `${digits}@c.us`;
    if (!raw.includes('@') && (digits.length < 8 || digits.length > 15)) {
      return toast('Informe o número com DDI e DDD, só dígitos (ex.: 5511999999999).', 'error');
    }
    if (!S.chats.some((c) => c.id === id)) {
      S.chats.unshift({ id, name: userPart(id), isGroup: false, unreadCount: 0, timestamp: 0, lastMessage: '' });
    }
    $('#new-chat-input').value = '';
    openChat(id);
  });

  $('#btn-back').addEventListener('click', () => {
    S.active = null;
    $('#app').classList.remove('chat-open');
    renderStatus();
    renderChats();
  });

  $('#btn-attach').addEventListener('click', () => $('#file').click());
  $('#btn-attachment-clear').addEventListener('click', () => {
    S.attachment = null;
    renderAttachment();
  });

  $('#file').addEventListener('change', (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > S.limits.maxMediaMb * 1024 * 1024) {
      return toast(`O arquivo passa do limite de ${S.limits.maxMediaMb} MB.`, 'error');
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result);
      S.attachment = {
        mimetype: file.type || 'application/octet-stream',
        data: result.slice(result.indexOf(',') + 1),
        filename: file.name,
      };
      renderAttachment();
    };
    reader.readAsDataURL(file);
  });

  $('#composer').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!S.active) return;
    const text = $('#text').value.trim();
    if (!text && !S.attachment) return;

    const payload = { to: S.active, text: text || undefined };
    if (S.attachment) payload.media = S.attachment;

    $('#send').disabled = true;
    try {
      await request('SEND_MESSAGE', payload);
      $('#text').value = '';
      S.attachment = null;
      renderAttachment();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      $('#send').disabled = false;
      $('#text').focus();
    }
  });

  // ---------- início ----------
  // Login por link (QR Code do terminal): http://IP:porta/#token=...
  // O trecho depois de # nunca é enviado ao servidor; é removido da barra de endereço.
  const linkToken = new URLSearchParams(location.hash.slice(1)).get('token');
  if (linkToken) {
    sessionStorage.setItem(TOKEN_KEY, linkToken);
    history.replaceState(null, '', location.pathname + location.search);
  }
  connect();
})();
