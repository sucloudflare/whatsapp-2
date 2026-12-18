# WA Mirror

Espelho self-hosted do WhatsApp Web. Um computador (o **host**) mantém a sessão do WhatsApp; qualquer navegador da sua rede (o **cliente**) lê as mensagens em tempo real e envia texto ou arquivos, tudo por um WebSocket autenticado.

> **Aviso:** o projeto usa o [whatsapp-web.js](https://github.com/pedroslopez/whatsapp-web.js), uma biblioteca **não oficial**. O WhatsApp pode restringir ou banir contas que usam automação. Teste primeiro com um número secundário e use por sua conta e risco.

## Funcionalidades

- Interface web responsiva: lista de conversas, histórico, envio de texto e anexos, QR Code para parear.
- Abre no celular lendo um QR Code do terminal, já logado.
- Sessão persistente: o QR Code do WhatsApp só é lido na primeira vez.
- Autenticação por token, com bloqueio temporário de IP após tentativas erradas.
- Proteção contra Cross-Site WebSocket Hijacking (verificação de `Origin`).
- Limite de comandos por conexão, validação rigorosa de todas as entradas e limite de tamanho de arquivos.
- Reconexão automática do WhatsApp (backoff exponencial) e do navegador ao servidor.
- Encerramento limpo (`SIGINT`/`SIGTERM`), endpoint `/healthz`, logs estruturados.
- Comando instalável (`npx wa-mirror`), Docker, Docker Compose e CI no GitHub Actions. Testes automatizados com o runner nativo do Node.

## Instalação

Requisitos: Node.js 20+. O Chrome usado pelo WhatsApp é baixado automaticamente na primeira instalação.

**Uma linha, sem instalar nada:**

```bash
npx wa-mirror --lan
```

**Ou instale o comando de vez:**

```bash
npm install -g wa-mirror
wa-mirror --lan
```

Com `--lan` o servidor aceita conexões da rede local e mostra, no terminal, **um QR Code para abrir a interface no celular já logado**. Aponte a câmera e pronto. Depois leia o QR Code do WhatsApp na tela (WhatsApp > Aparelhos conectados) e a sessão fica salva em `~/.wa-mirror`.

Rodando direto do GitHub, sem publicar no npm:

```bash
npx github:SEU-USUARIO/wa-mirror --lan
```

Para desenvolver (clonando o repositório):

```bash
git clone https://github.com/SEU-USUARIO/wa-mirror.git
cd wa-mirror
npm install
npm start
```

### Comandos e opções

| Comando | O que faz |
|---|---|
| `wa-mirror` ou `wa-mirror start` | Inicia o servidor |
| `wa-mirror token` | Mostra o token de acesso |
| `wa-mirror doctor` | Verifica Node, Chrome, pasta de dados e porta |
| `wa-mirror --help` | Lista todas as opções |

Opções principais: `--lan` (rede local), `--port <n>`, `--host <endereço>`, `--data-dir <pasta>`, `--no-qr` (não mostra o QR de acesso), `--ignore-groups`, `--log-level <nível>`. As opções da linha de comando vencem o `.env`.

O QR Code de acesso contém o token no trecho depois do `#` do link. Esse trecho nunca é enviado ao servidor e é apagado da barra de endereço assim que a página abre. Ainda assim, não mostre a tela do terminal para outras pessoas; use `--no-qr` se preferir digitar o token.

### Docker

```bash
cp .env.example .env
docker compose up -d --build
docker compose logs -f      # mostra o token gerado e o QR Code
```

A sessão fica no volume `wa-data`. Por padrão a porta só é publicada em `127.0.0.1`. No Docker o QR de acesso do celular não aparece; abra a interface e digite o token.

## Acesso por outros computadores

Por padrão o servidor escuta só em `127.0.0.1`. Para abrir de outro computador da rede, defina `HOST=0.0.0.0` no `.env`. O token trafega em texto puro se você usar HTTP, então fora de uma rede totalmente confiável coloque um proxy reverso com HTTPS na frente e defina `TRUST_PROXY=true`. Exemplo com [Caddy](https://caddyserver.com):

```
wa.seudominio.com {
    reverse_proxy 127.0.0.1:8080
}
```

O Caddy já encaminha WebSocket e emite o certificado automaticamente.

## Configuração

Todas as opções são variáveis de ambiente (ou `.env`). Veja `.env.example`.

| Variável | Padrão | Descrição |
|---|---|---|
| `HOST` | `127.0.0.1` | Endereço de escuta (`0.0.0.0` expõe na rede) |
| `PORT` | `8080` | Porta HTTP e WebSocket |
| `AUTH_TOKEN` | gerado | Token de acesso (mín. 16 caracteres). Vazio: gera e salva em `data/auth-token` |
| `DATA_DIR` | `./data` | Sessão do WhatsApp e token |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`, `silent` |
| `ALLOWED_ORIGINS` | vazio | Origens extras aceitas no WebSocket (vírgula). Vazio: só a mesma origem da página |
| `TRUST_PROXY` | `false` | Usa `X-Forwarded-For` para identificar o IP do cliente |
| `MAX_MEDIA_MB` | `16` | Tamanho máximo de anexo |
| `RATE_LIMIT_PER_MINUTE` | `60` | Comandos por minuto, por conexão |
| `AUTH_TIMEOUT_MS` | `10000` | Tempo para o cliente enviar o token |
| `IGNORE_GROUPS` | `false` | Ignora mensagens de grupos |
| `CHROME_PATH` | vazio | Chrome/Chromium já instalado |

## Protocolo WebSocket

Endpoint: `/ws`. Cliente envia `{ "action", "id"?, "payload" }`; servidor responde `{ "type", "payload", "replyTo"? }`, onde `replyTo` repete o `id` do pedido. A primeira mensagem deve ser `AUTH`, senão a conexão é fechada.

| Ação (cliente → servidor) | Payload | Resposta |
|---|---|---|
| `AUTH` | `{ token }` | `AUTH_OK` + `STATUS` (+ `QR_CODE` se houver) |
| `PING` | | `PONG` |
| `GET_CHATS` | `{ limit? }` (até 200) | `CHATS` |
| `GET_MESSAGES` | `{ chatId, limit? }` (até 100) | `MESSAGES` |
| `SEND_MESSAGE` | `{ to, text?, media?: { mimetype, data (base64), filename? } }` | `MSG_SENT` |
| `LOGOUT` | | `LOGGED_OUT` |

Eventos enviados sem pedido: `STATUS` (`starting`, `qr`, `authenticated`, `ready`, `disconnected`, `auth_failure`), `QR_CODE` (imagem PNG em data URL) e `MESSAGE` (recebida ou enviada). Erros chegam como `ERROR { code, message }`. Códigos de fechamento: `4401` não autorizado, `4403` origem bloqueada, `4429` muitas tentativas.

## Estrutura

```
bin/
  wa-mirror.js  executável do comando (npx / npm -g)
src/
  cli.js        comandos e opções da linha de comando
  index.js      inicialização, banner, QR de acesso e encerramento limpo
  config.js     leitura e validação das variáveis de ambiente
  server.js     HTTP (interface + /healthz) e WebSocket
  whatsapp.js   wrapper do whatsapp-web.js (estados, reconexão, comandos)
  protocol.js   validação de todos os comandos recebidos
  security.js   comparação de token, rate limit, bloqueio de IP
  logger.js     logger simples sem dependências
public/         interface web (HTML, CSS e JS puro, sem build)
test/           testes com node:test
```

## Desenvolvimento

```bash
npm run dev     # reinicia ao salvar
npm test        # testes (não precisam de WhatsApp nem de Chrome)
npm run check   # checagem de sintaxe
```

## Publicar no npm

```bash
npm login
npm publish          # o prepublishOnly roda a checagem e os testes antes
```

Se o nome `wa-mirror` já existir no npm, use um escopo: troque `"name"` em `package.json` por `"@seu-usuario/wa-mirror"` e publique com `npm publish --access public`. Depois, o comando fica `npx @seu-usuario/wa-mirror --lan`.

## Migrando do script Python original

A versão 2 substitui o gerador `.py`: tudo roda direto com `npm start`, sem criar pastas nem reinstalar dependências a cada execução, e a sessão não é mais apagada.

## Ideias para o futuro

Download de mídias recebidas, envio para vários clientes com permissões diferentes, notificações do navegador, histórico persistido em SQLite.

## Licença

MIT. Troque `SEU NOME` no arquivo `LICENSE`.
