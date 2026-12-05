require('dotenv').config();

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in the environment.');
}

function isSingleSessionEnabled() {
  return process.env.ENABLE_SINGLE_SESSION !== 'false';
}

module.exports = { JWT_SECRET, isSingleSessionEnabled };
