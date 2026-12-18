'use strict';

const crypto = require('node:crypto');

/** Comparação em tempo constante (evita ataques de timing no token). */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** Limitador de taxa por conexão (token bucket). */
class TokenBucket {
  constructor(capacity, refillPerSec, now = Date.now) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.now = now;
    this.tokens = capacity;
    this.last = now();
  }

  take() {
    const t = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((t - this.last) / 1000) * this.refillPerSec);
    this.last = t;
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }
}

/** Bloqueia temporariamente um IP após várias tentativas de login erradas. */
class AuthThrottle {
  constructor({ maxFailures = 5, lockMs = 60_000, now = Date.now } = {}) {
    this.maxFailures = maxFailures;
    this.lockMs = lockMs;
    this.now = now;
    this.entries = new Map();
  }

  isLocked(key) {
    const entry = this.entries.get(key);
    if (!entry || !entry.until) return false;
    if (entry.until > this.now()) return true;
    this.entries.delete(key);
    return false;
  }

  fail(key) {
    if (this.entries.size > 1000) this.#prune();
    const entry = this.entries.get(key) || { count: 0, until: 0 };
    entry.count += 1;
    if (entry.count >= this.maxFailures) {
      entry.until = this.now() + this.lockMs;
      entry.count = 0;
    }
    this.entries.set(key, entry);
  }

  success(key) {
    this.entries.delete(key);
  }

  #prune() {
    const t = this.now();
    for (const [key, e] of this.entries) if (e.until && e.until <= t) this.entries.delete(key);
  }
}

module.exports = { safeEqual, TokenBucket, AuthThrottle };
