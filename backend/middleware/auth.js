const jwt = require('jsonwebtoken');
const db = require('../config/database');
const { JWT_SECRET, isSingleSessionEnabled } = require('../config/auth');

module.exports = (roles = []) => {
  // If role is passed as a string, convert to array
  if (typeof roles === 'string') {
    roles = [roles];
  }

  return async (req, res, next) => {
    const authHeader = req.headers['authorization'];
    let token = authHeader && authHeader.split(' ')[1]; // "Bearer <token>"

    // Support EventSource/SSE by checking query params token
    if (!token && req.query && req.query.token) {
      token = req.query.token;
    }

    if (!token) {
      return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Access denied. No token provided.' });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, JWT_SECRET);
    } catch (error) {
      return res.status(401).json({
        code: error.name === 'TokenExpiredError' ? 'ACCESS_TOKEN_EXPIRED' : 'INVALID_ACCESS_TOKEN',
        error: 'Invalid or expired token.'
      });
    }

    req.user = decoded;

    try {
      if (decoded.role === 'telecaller') {
        const userCheck = await db.query(
          'SELECT current_token, is_active FROM users WHERE id = $1',
          [decoded.id]
        );
        if (userCheck.rows.length === 0) {
          return res.status(401).json({
            code: 'ACCOUNT_DISABLED',
            error: 'account_disabled',
            message: 'Your account was deactivated by admin.'
          });
        }
        const userRow = userCheck.rows[0];
        if (userRow.is_active === false) {
          return res.status(401).json({
            code: 'ACCOUNT_DISABLED',
            error: 'account_disabled',
            message: 'Your account was deactivated by admin.'
          });
        }
        const currentToken = userRow.current_token;
        if (isSingleSessionEnabled() && currentToken && currentToken !== token) {
          return res.status(401).json({
            code: 'SESSION_REPLACED',
            error: 'multiple_logins',
            message: 'This session is no longer current.'
          });
        }
      }

      if (roles.length > 0) {
        const allowedRoles = [...roles];
        if (roles.includes('admin') && !allowedRoles.includes('superadmin')) {
          allowedRoles.push('superadmin');
        }
        if (!allowedRoles.includes(req.user.role)) {
          return res.status(403).json({ code: 'FORBIDDEN', error: 'Access forbidden. Insufficient permissions.' });
        }
      }

      if (req.user.companyRegNum) {
        const compCheck = await db.queryMain(
          'SELECT name, admin_email, admin_password_hash, admin_plain_password, subscription_end FROM companies WHERE reg_num = $1',
          [req.user.companyRegNum]
        );
        if (compCheck.rows.length === 0 && req.user.role === 'telecaller') {
          return res.status(401).json({
            code: 'ACCOUNT_DISABLED',
            error: 'account_disabled',
            message: 'Your account was deactivated by admin.'
          });
        }
        if (compCheck.rows.length > 0) {
          const company = compCheck.rows[0];
          await db.ensureCompanySchema(
            req.user.companyRegNum,
            company.name,
            company.admin_email,
            company.admin_password_hash,
            company.admin_plain_password
          );

          const path = req.originalUrl || '';
          const isRenewalOrMe = path.includes('/renew-subscription-with-payment') ||
            path.includes('/razorpay-order') ||
            path.includes('/me') ||
            path.includes('/login');
          if (!isRenewalOrMe && company.subscription_end) {
            const expiry = db.parseSafeDate(company.subscription_end);
            if (expiry && expiry < new Date()) {
              return res.status(403).json({
                code: 'SUBSCRIPTION_EXPIRED',
                error: 'subscription_expired',
                message: 'Your company subscription has expired. Please renew the plan.'
              });
            }
          }
        }
      }
      next();
    } catch (error) {
      console.error('Authentication middleware dependency error:', error);
      return res.status(503).json({
        code: 'AUTH_SERVICE_UNAVAILABLE',
        error: 'Authentication service is temporarily unavailable. Please retry.'
      });
    }
  };
};
