'use strict';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };
const COLORS = { debug: '\x1b[90m', info: '\x1b[36m', warn: '\x1b[33m', error: '\x1b[31m' };
const RESET = '\x1b[0m';

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Logger mínimo, sem dependências. Use logger.child('escopo') para separar módulos. */
function createLogger(level = 'info', scope = 'app') {
  const threshold = LEVELS[level] ?? LEVELS.info;
  const useColor = process.stdout.isTTY && !process.env.NO_COLOR;

  const emit = (lvl, message, meta) => {
    if (LEVELS[lvl] < threshold) return;
    const tag = lvl.toUpperCase().padEnd(5);
    const coloredTag = useColor ? `${COLORS[lvl]}${tag}${RESET}` : tag;
    const line = `${new Date().toISOString()} ${coloredTag} [${scope}] ${message}${meta ? ' ' + safeJson(meta) : ''}`;
    (lvl === 'warn' || lvl === 'error' ? console.error : console.log)(line);
  };

  return {
    debug: (m, x) => emit('debug', m, x),
    info: (m, x) => emit('info', m, x),
    warn: (m, x) => emit('warn', m, x),
    error: (m, x) => emit('error', m, x),
    child: (name) => createLogger(level, scope === 'app' ? name : `${scope}:${name}`),
  };
}

module.exports = { createLogger };
