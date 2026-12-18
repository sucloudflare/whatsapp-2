'use strict';

require('dotenv').config({ quiet: true });

const os = require('node:os');
const qrTerminal = require('qrcode-terminal');
const { loadConfig, ensureAuthToken } = require('./config');
const { createLogger } = require('./logger');
const { createServer } = require('./server');
const { WhatsAppService } = require('./whatsapp');

function lanUrls(host, port) {
  if (host !== '0.0.0.0') return [`http://${host}:${port}`];
  const urls = [`http://localhost:${port}`];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const addr of list || []) {
      if (addr.family === 'IPv4' && !addr.internal) urls.push(`http://${addr.address}:${port}`);
    }
  }
  return urls;
}

async function main({ phoneQr = true } = {}) {
  const baseConfig = loadConfig();
  const logger = createLogger(baseConfig.logLevel);
  const { token, generated, source } = ensureAuthToken(baseConfig);
  const config = Object.freeze({ ...baseConfig, authToken: token });

  const wa = new WhatsAppService({ config, logger });
  const server = createServer({ config, wa, logger });
  const { port } = await server.start();

  console.log('\n  WA Mirror');
  for (const url of lanUrls(config.host, port)) console.log(`  Interface web: ${url}`);
  if (generated) {
    console.log(`\n  Token de acesso (gerado agora): ${token}`);
    console.log(`  Salvo em: ${source}`);
  } else {
    console.log(`\n  Token de acesso: veja ${source === 'env' ? 'AUTH_TOKEN no .env' : source}`);
  }
  if (config.host === '0.0.0.0') {
    console.log('  Aviso: exposto na rede. Prefira HTTPS via proxy reverso (veja o README).');
    const lan = lanUrls(config.host, port).find((u) => !u.includes('localhost'));
    if (phoneQr && lan) {
      console.log('\n  Abra no celular: aponte a câmera para o QR Code abaixo (entra já logado).');
      console.log('  Ele contém o token, então não compartilhe a tela do terminal.\n');
      qrTerminal.generate(`${lan}/#token=${token}`, { small: true });
    }
  } else {
    console.log('  Para abrir no celular, reinicie com: wa-mirror --lan');
  }
  console.log('');

  wa.start().catch((err) => logger.error('Falha ao iniciar o WhatsApp', { error: err.message }));

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    logger.info(`Recebido ${signal}. Encerrando...`);
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    await server.stop().catch(() => {});
    await wa.stop().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => logger.error('Promise rejeitada sem tratamento', { reason: String(reason) }));
}

module.exports = { main };

if (require.main === module) {
  main().catch((err) => {
    console.error(`Erro fatal: ${err.message}`);
    process.exit(1);
  });
}
