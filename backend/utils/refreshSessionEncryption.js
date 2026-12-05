const crypto = require('crypto');

const ENCRYPTION_VERSION = 'v1';
const ENCRYPTION_KEY_INFO = Buffer.from('eazzio-refresh-session-recovery');
const ENCRYPTION_SALT = Buffer.from('refresh-session-v1');

function deriveEncryptionKey(secret) {
  return Buffer.from(
    crypto.hkdfSync('sha256', Buffer.from(secret), ENCRYPTION_SALT, ENCRYPTION_KEY_INFO, 32)
  );
}

function encryptRefreshSession(value, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveEncryptionKey(secret), iv);
  const encrypted = Buffer.concat([
    cipher.update(String(value), 'utf8'),
    cipher.final()
  ]);
  const authTag = cipher.getAuthTag();
  return [
    ENCRYPTION_VERSION,
    iv.toString('base64'),
    authTag.toString('base64'),
    encrypted.toString('base64')
  ].join('.');
}

function decryptRefreshSession(value, secret, legacySecret) {
  const [version, ivText, authTagText, encryptedText] = String(value).split('.');
  if (version !== ENCRYPTION_VERSION || !ivText || !authTagText || !encryptedText) {
    throw new Error('Stored refresh session has an unsupported encryption format.');
  }

  const secrets = [...new Set([secret, legacySecret].filter(Boolean))];
  for (const candidateSecret of secrets) {
    try {
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        deriveEncryptionKey(candidateSecret),
        Buffer.from(ivText, 'base64')
      );
      decipher.setAuthTag(Buffer.from(authTagText, 'base64'));
      return Buffer.concat([
        decipher.update(Buffer.from(encryptedText, 'base64')),
        decipher.final()
      ]).toString('utf8');
    } catch (error) {
      if (candidateSecret === secrets[secrets.length - 1]) throw error;
    }
  }

  throw new Error('Stored refresh session could not be decrypted.');
}

module.exports = { encryptRefreshSession, decryptRefreshSession };
