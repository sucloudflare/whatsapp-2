'use strict';

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const pkg = require('../package.json');

const COMMANDS = ['start', 'token', 'doctor', 'help'];

const HELP = `
wa-mirror ${pkg.version}
Espelho self-hosted do WhatsApp Web, acessível pelo navegador (inclusive no celular).

Uso:
  wa-mirror [comando] [opções]

Comandos:
  start     Inicia o servidor (padrão)
  token     Mostra o token de acesso
  doctor    Verifica Node, Chrome, pasta de dados e porta
  help      Mostra esta ajuda

Opções:
  --lan                 Aceita conexões da rede local (para abrir no celular)
  --port <n>            Porta (padrão 8080)
  --host <endereço>     Endereço de escuta (padrão 127.0.0.1)
  --data-dir <pasta>    Onde guardar sessão e token (padrão ~/.wa-mirror)
  --token <valor>       Token de acesso (prefira AUTH_TOKEN no ambiente)
  --log-level <nível>   debug | info | warn | error | silent
  --ignore-groups       Ignora mensagens de grupos
  --no-qr               Não mostra o QR Code de acesso para o celular
  -v, --version         Mostra a versão
  -h, --help            Mostra esta ajuda

Exemplos:
  npx wa-mirror --lan
  wa-mirror --port 9000 --lan
  wa-mirror token
`;

const VALUE_FLAGS = {
  '--port': 'PORT',
  '--host': 'HOST',
  '--data-dir': 'DATA_DIR',
  '--token': 'AUTH_TOKEN',
  '--log-level': 'LOG_LEVEL',
};

/** Converte os argumentos da linha de comando em { command, env, phoneQr, ... }. Sem efeitos colaterais. */
function parseArgs(argv) {
  const result = { command: 'start', env: {}, phoneQr: true, help: false, version: false, error: null };
  const args = [...argv];

  if (args[0] && !args[0].startsWith('-')) result.command = args.shift();
  if (!COMMANDS.includes(result.command)) {
    result.error = `Comando desconhecido: ${result.command}`;
    return result;
  }
  if (result.command === 'help') result.help = true;

  while (args.length) {
    let arg = args.shift();
    let inline;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq > 0) {
      inline = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }

    if (arg === '-h' || arg === '--help') result.help = true;
    else if (arg === '-v' || arg === '--version') result.version = true;
    else if (arg === '--lan') result.env.HOST = '0.0.0.0';
    else if (arg === '--ignore-groups') result.env.IGNORE_GROUPS = 'true';
    else if (arg === '--no-qr') result.phoneQr = false;
    else if (VALUE_FLAGS[arg]) {
      const value = inline ?? args.shift();
      if (value === undefined || value.startsWith('--')) {
        result.error = `A opção ${arg} precisa de um valor.`;
        return result;
      }
      result.env[VALUE_FLAGS[arg]] = value;
    } else {
      result.error = `Opção desconhecida: ${arg}`;
      return result;
    }
  }
  return result;
}

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  try {
    return require('puppeteer').executablePath();
  } catch {
    return null;
  }
}

function portIsFree(port, host) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });
}

async function doctor() {
  const { loadConfig } = require('./config');
  const config = loadConfig();
  const results = [];
  const check = (label, ok, detail) => results.push({ label, ok, detail });

  const major = Number(process.versions.node.split('.')[0]);
  check('Node.js 20 ou superior', major >= 20, process.version);

  const chrome = chromePath();
  check('Chrome/Chromium encontrado', Boolean(chrome && fs.existsSync(chrome)), chrome || 'não encontrado (defina CHROME_PATH)');

  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.accessSync(config.dataDir, fs.constants.W_OK);
    check('Pasta de dados gravável', true, config.dataDir);
  } catch (err) {
    check('Pasta de dados gravável', false, `${config.dataDir} (${err.code})`);
  }

  const free = await portIsFree(config.port, config.host);
  check(`Porta ${config.port} livre`, free, free ? 'ok' : 'em uso (talvez o wa-mirror já esteja rodando)');

  for (const r of results) console.log(`${r.ok ? '[ok]    ' : '[falha] '} ${r.label}: ${r.detail}`);
  return results.every((r) => r.ok) ? 0 : 1;
}

async function run(argv) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    console.error(`${parsed.error}\nUse "wa-mirror --help" para ver as opções.`);
    return 2;
  }
  if (parsed.version) {
    console.log(pkg.version);
    return 0;
  }
  if (parsed.help) {
    console.log(HELP);
    return 0;
  }

  require('dotenv').config(); // .env da pasta atual (opcional)
  Object.assign(process.env, parsed.env); // as opções da linha de comando vencem o .env
  if (!process.env.DATA_DIR) process.env.DATA_DIR = path.join(os.homedir(), '.wa-mirror');

  if (parsed.command === 'doctor') return doctor();

  if (parsed.command === 'token') {
    const { loadConfig, ensureAuthToken } = require('./config');
    const { token, source } = ensureAuthToken(loadConfig());
    console.log(token);
    console.error(`(origem: ${source === 'env' ? 'AUTH_TOKEN' : source})`);
    return 0;
  }

  await require('./index').main({ phoneQr: parsed.phoneQr });
  return 0;
}

module.exports = { parseArgs, run, HELP };
