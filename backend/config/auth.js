require('dotenv').config();

const JWT_SECRET = process.env.JWT_SECRET;
const REFRESH_SECRET = process.env.REFRESH_SECRET;

if (!JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in the environment.');
}

if (!REFRESH_SECRET) {
  throw new Error('REFRESH_SECRET must be set in the environment.');
}

function isSingleSessionEnabled() {
  return process.env.ENABLE_SINGLE_SESSION === 'true';
}

module.exports = { JWT_SECRET, REFRESH_SECRET, isSingleSessionEnabled };
