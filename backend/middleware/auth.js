const jwt = require('jsonwebtoken');
const db = require('../config/database');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_for_eazzio_telecaller_system_2026';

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
      return res.status(401).json({ error: 'Access denied. No token provided.' });
    }

    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      req.user = decoded;

      // Check if user is in a read-only Demo company and attempting a write action
      // (Converted to working mode, so checks are commented out below)
      /*
      if (req.user && req.user.companyRegNum && req.user.companyRegNum.startsWith('EAZ-DEMO-')) {
        if (req.method !== 'GET') {
          return res.status(403).json({ error: 'demo_readonly', message: 'Actions are disabled in read-only demo mode.' });
        }
      }
      */

      // Single active session, active status & device revocation check for telecallers
      if (req.user.role === 'telecaller') {
        const userCheck = await db.query('SELECT current_token, is_active FROM users WHERE id = $1', [req.user.id]);
        if (userCheck.rows.length === 0) {
          return res.status(401).json({ error: 'user_not_found', message: 'Account no longer exists.' });
        }
        const userRow = userCheck.rows[0];
        if (userRow.is_active === false) {
          return res.status(401).json({ error: 'user_deactivated', message: 'Your account has been deactivated.' });
        }
        const currentToken = userRow.current_token;
        if (currentToken && currentToken !== token) {
          return res.status(401).json({ error: 'multiple_logins', message: 'You have logged in on another device.' });
        }
        if (req.user.deviceId) {
          try {
            const devCheck = await db.query('SELECT revoked_at FROM devices WHERE id = $1 AND user_id = $2', [req.user.deviceId, req.user.id]);
            if (devCheck.rows.length > 0 && devCheck.rows[0].revoked_at) {
              return res.status(401).json({ error: 'device_revoked', message: 'This device has been revoked by your administrator.' });
            }
          } catch (devErr) {
            // devices table may not exist yet during rolling upgrade
          }
        }
      }

      // Check user role if roles array is defined
      if (roles.length > 0) {
        const allowedRoles = [...roles];
        if (roles.includes('admin') && !allowedRoles.includes('superadmin')) {
          allowedRoles.push('superadmin');
        }
        if (!allowedRoles.includes(req.user.role)) {
          return res.status(403).json({ error: 'Access forbidden. Insufficient permissions.' });
        }
      }

      // If user is associated with a company, check schema health and subscription expiry
      if (req.user.companyRegNum) {
        try {
          const compCheck = await db.queryMain('SELECT name, admin_email, admin_password_hash, admin_plain_password, subscription_end FROM companies WHERE reg_num = $1', [req.user.companyRegNum]);
          if (compCheck.rows.length > 0) {
            const company = compCheck.rows[0];

            // Auto-heal missing tenant database schemas on demand
            await db.ensureCompanySchema(
              req.user.companyRegNum,
              company.name,
              company.admin_email,
              company.admin_password_hash,
              company.admin_plain_password
            );

            // Subscription check
            const path = req.originalUrl || '';
            const isRenewalOrMe = path.includes('/renew-subscription-with-payment') ||
              path.includes('/razorpay-order') ||
              path.includes('/me') ||
              path.includes('/login');

            if (!isRenewalOrMe && company.subscription_end) {
              const now = new Date();
              const expiry = db.parseSafeDate(company.subscription_end);
              if (expiry && expiry < now) {
                return res.status(403).json({
                  error: 'subscription_expired',
                  message: 'Your company\'s Eazzio subscription has expired. Please renew your subscription to access this resource.'
                });
              }
            }
          }
        } catch (err) {
          console.error('Middleware schema / subscription check error:', err);
        }
      }

      next();
    } catch (error) {
      console.error('JWT verification error:', error);
      res.status(401).json({ error: 'Invalid or expired token.' });
    }
  };
};

