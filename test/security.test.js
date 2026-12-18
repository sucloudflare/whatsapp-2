'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { safeEqual, TokenBucket, AuthThrottle } = require('../src/security');

test('safeEqual compara strings corretamente', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual('abc', undefined), false);
});

test('TokenBucket limita e recarrega com o tempo', () => {
  let now = 0;
  const bucket = new TokenBucket(2, 1, () => now);
  assert.equal(bucket.take(), true);
  assert.equal(bucket.take(), true);
  assert.equal(bucket.take(), false);
  now += 1000;
  assert.equal(bucket.take(), true);
  assert.equal(bucket.take(), false);
});

test('AuthThrottle bloqueia após falhas e libera depois do prazo', () => {
  let now = 0;
  const throttle = new AuthThrottle({ maxFailures: 3, lockMs: 1000, now: () => now });
  throttle.fail('ip');
  throttle.fail('ip');
  assert.equal(throttle.isLocked('ip'), false);
  throttle.fail('ip');
  assert.equal(throttle.isLocked('ip'), true);
  now += 1001;
  assert.equal(throttle.isLocked('ip'), false);
});

test('AuthThrottle zera o contador em caso de sucesso', () => {
  const throttle = new AuthThrottle({ maxFailures: 2 });
  throttle.fail('ip');
  throttle.success('ip');
  throttle.fail('ip');
  assert.equal(throttle.isLocked('ip'), false);
});
