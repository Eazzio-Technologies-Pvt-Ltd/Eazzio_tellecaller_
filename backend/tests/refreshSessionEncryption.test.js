const test = require('node:test');
const assert = require('node:assert/strict');
const {
  encryptRefreshSession,
  decryptRefreshSession
} = require('../utils/refreshSessionEncryption');

const secret = 'unit-test-secret-that-is-not-used-outside-tests';

test('refresh session encryption can restore the rotated token pair', () => {
  const session = JSON.stringify({
    accessToken: 'access-token',
    refreshToken: 'refresh-token'
  });
  const encrypted = encryptRefreshSession(session, secret);

  assert.notEqual(encrypted, session);
  assert.equal(decryptRefreshSession(encrypted, secret), session);
});

test('refresh session encryption rejects tampered ciphertext', () => {
  const encrypted = encryptRefreshSession('refresh-session', secret);
  const parts = encrypted.split('.');
  parts[3] = `${parts[3].slice(0, -2)}AA`;

  assert.throws(
    () => decryptRefreshSession(parts.join('.'), secret),
    /authenticate|Unsupported state|unable to authenticate/i
  );
});
