const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const db = require('../config/database');
const nodemailer = require('nodemailer');
const { JWT_SECRET, REFRESH_SECRET, isSingleSessionEnabled } = require('../config/auth');
const {
  encryptRefreshSession,
  decryptRefreshSession
} = require('../utils/refreshSessionEncryption');

const ACCESS_TOKEN_EXPIRY = '1h';
const ACCESS_TOKEN_SECONDS = 60 * 60;
const REFRESH_TOKEN_DAYS = 90;
const REFRESH_REPLAY_GRACE_SECONDS = 60;
const REFRESH_COOKIE_NAME = 'eazzio_refresh_token';

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

function parseCookies(req) {
  const header = req.headers && req.headers.cookie;
  const cookies = {};
  if (!header) return cookies;
  header.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx > -1) {
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      try {
        cookies[key] = decodeURIComponent(val);
      } catch (_) {
        cookies[key] = val;
      }
    }
  });
  return cookies;
}

function isHttpsRequest(req) {
  return Boolean(req.secure || (req.headers && req.headers['x-forwarded-proto'] === 'https'));
}

function setRefreshCookie(res, req, rawToken) {
  const maxAgeMs = REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000;
  res.cookie(REFRESH_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: isHttpsRequest(req),
    sameSite: isHttpsRequest(req) ? 'none' : 'lax',
    path: '/api/auth',
    maxAge: maxAgeMs
  });
}

function clearRefreshCookie(res, req) {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: isHttpsRequest(req),
    sameSite: isHttpsRequest(req) ? 'none' : 'lax',
    path: '/api/auth'
  });
}

async function upsertDevice({ userId, deviceUid, platform, deviceName, appVersion }) {
  if (!deviceUid) return null;
  const existing = await db.query('SELECT id, revoked_at FROM devices WHERE user_id = $1 AND device_uid = $2', [userId, deviceUid]);
  if (existing.rows.length > 0) {
    const dev = existing.rows[0];
    await db.query(
      `UPDATE devices SET platform = COALESCE($1, platform), device_name = COALESCE($2, device_name), app_version = COALESCE($3, app_version), revoked_at = NULL, last_sync_at = CURRENT_TIMESTAMP WHERE id = $4`,
      [platform || null, deviceName || null, appVersion || null, dev.id]
    );
    return dev.id;
  }
  const inserted = await db.query(
    `INSERT INTO devices (user_id, device_uid, platform, device_name, app_version, last_sync_at) VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP) RETURNING id`,
    [userId, deviceUid, platform || 'android', deviceName || null, appVersion || null]
  );
  return inserted.rows[0].id;
}

function signAccessToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: ACCESS_TOKEN_EXPIRY });
}

async function createRefreshTokenRecord({ userId, companyRegNum, role, deviceId }) {
  const rawToken = crypto.randomBytes(48).toString('hex');
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000);
  const res = await db.queryMain(
    `INSERT INTO refresh_tokens (user_id, company_reg_num, role, device_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [userId, companyRegNum || null, role, deviceId || null, tokenHash, expiresAt]
  );
  return { id: res.rows[0].id, rawToken };
}

async function getRecoverableRefreshSession(record) {
  let current = record;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (!current.replaced_by_id || !current.replacement_session_encrypted) return null;

    const storedSession = JSON.parse(
      decryptRefreshSession(
        current.replacement_session_encrypted,
        REFRESH_SECRET,
        JWT_SECRET
      )
    );
    if (
      typeof storedSession.accessToken !== 'string' ||
      typeof storedSession.refreshToken !== 'string'
    ) {
      throw new Error('Stored refresh-session recovery data has an invalid shape.');
    }

    const childRes = await db.queryMain(
      'SELECT * FROM refresh_tokens WHERE id = $1 AND user_id = $2',
      [current.replaced_by_id, record.user_id]
    );
    if (childRes.rows.length === 0) return null;

    const child = childRes.rows[0];
    if (hashToken(storedSession.refreshToken) !== child.token_hash) {
      throw new Error('Stored refresh-session recovery token does not match its replacement row.');
    }

    const childExpiresAt = db.parseSafeDate(child.expires_at);
    if (!child.revoked_at && childExpiresAt && childExpiresAt > new Date()) {
      return storedSession;
    }
    current = child;
  }

  return null;
}

async function isTelecallerAccountDisabled(record) {
  if (record.role !== 'telecaller' || !record.company_reg_num) return false;
  const result = await db.dbStorage.run(
    { companyRegNum: record.company_reg_num },
    () => db.query('SELECT is_active FROM users WHERE id = $1', [record.user_id])
  );
  return result.rows.length === 0 || result.rows[0].is_active === false;
}

async function revokeUserRefreshTokens({ userId, companyRegNum, role }) {
  if (companyRegNum) {
    await db.queryMain(
      `UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND company_reg_num = $2 AND ($3::text IS NULL OR role = $3) AND revoked_at IS NULL`,
      [userId, companyRegNum, role || null]
    );
  } else {
    await db.queryMain(
      `UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND company_reg_num IS NULL AND revoked_at IS NULL`,
      [userId]
    );
  }
}

function getTrackingDate(dateInput) {
  if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
    return dateInput;
  }
  const d = dateInput ? new Date(dateInput) : new Date();
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false
  });
  const parts = formatter.formatToParts(d);
  const partMap = {};
  parts.forEach(p => partMap[p.type] = p.value);
  const year = parseInt(partMap.year, 10);
  const month = parseInt(partMap.month, 10);
  const day = parseInt(partMap.day, 10);
  const targetYear = year;
  const targetMonth = String(month).padStart(2, '0');
  const targetDay = String(day).padStart(2, '0');
  return `${targetYear}-${targetMonth}-${targetDay}`;
}

require('dotenv').config();

const mailTransporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: parseInt(process.env.SMTP_PORT || '587', 10),
  secure: process.env.SMTP_SECURE === 'true' || parseInt(process.env.SMTP_PORT || '587', 10) === 465,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
  tls: {
    // Helpful to circumvent handshake or self-signed cert issues on various servers
    rejectUnauthorized: false
  }
});


// Helper to parse optional non-negative salary
function parseOptionalSalary(val) {
  if (val === undefined || val === null || val === '') return { valid: true, value: null };
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) {
    return { valid: false, error: 'Salary must be a valid non-negative number.' };
  }
  return { valid: true, value: Math.round(num * 100) / 100 };
}

// Register User — enforces telecaller cap for company admins
exports.register = async (req, res) => {
  const { name, email, password, role, salary } = req.body;

  const userRole = role || 'telecaller';
  const finalPassword = password || (userRole === 'telecaller' ? 'telecaller_nopassword' : '');
  const salaryCheck = parseOptionalSalary(salary);
  if (!salaryCheck.valid) {
    return res.status(400).json({ error: salaryCheck.error });
  }

  if (!name || !email || !finalPassword) {
    return res.status(400).json({ error: 'Please provide name, email/mobile number, and password.' });
  }

  try {
    const userExists = await db.query('SELECT * FROM users WHERE email = $1', [email]);
    if (userExists.rows.length > 0) {
      return res.status(400).json({ error: 'User already exists with this email/mobile number.' });
    }

    // Enforce telecaller cap for company admins adding telecallers
    if (userRole === 'telecaller' && req.user && req.user.companyRegNum) {
      if (req.user.companyRegNum.startsWith('EAZ-DEMO-')) {
        const currentCount = await db.getCompanyTelecallerCount(req.user.companyRegNum);
        if (currentCount >= 1) {
          return res.status(403).json({
            error: 'please take subscription'
          });
        }
      } else {
        const compData = await db.queryMain('SELECT no_of_telecallers, price_per_telecaller, plan_type FROM companies WHERE reg_num = $1', [req.user.companyRegNum]);
        if (compData.rows.length > 0) {
          const allowedLimit = compData.rows[0].no_of_telecallers || 0;
          const currentCount = await db.getCompanyTelecallerCount(req.user.companyRegNum);
          if (allowedLimit > 0 && currentCount >= allowedLimit) {
            const planType = compData.rows[0].plan_type || 'monthly';
            const rate = planType === 'annual' ? 49 * 12 : 59;
            return res.status(403).json({
              error: 'limit_exceeded',
              allowedLimit,
              currentCount,
              planType,
              rate,
              message: `Telecaller limit of ${allowedLimit} reached. Adding this telecaller requires a payment of ₹${rate} for an extra seat.`
            });
          }
        }
      }
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(finalPassword, salt);

    const insRes = await db.query(
      'INSERT INTO users (name, email, password_hash, plain_password, role, salary) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name, email, role, salary',
      [name, email, passwordHash, finalPassword, userRole, salaryCheck.value]
    );

    res.status(201).json({
      message: 'User registered successfully.',
      user: insRes.rows[0]
    });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ error: 'Server error during registration.' });
  }
};

// Login User
exports.login = async (req, res) => {
  const { email, password, companyRegNum, deviceUid, platform, deviceName, appVersion, clientType } = req.body;

  if (!email) {
    return res.status(400).json({ error: 'Please provide email or mobile number.' });
  }

  try {
    // Case 1: Telecaller login (requires mobile number & companyRegNum)
    if (companyRegNum) {
      // Verify company registration number exists in master db
      const compCheck = await db.queryMain('SELECT * FROM companies WHERE reg_num = $1', [companyRegNum]);
      if (compCheck.rows.length === 0) {
        return res.status(400).json({ error: 'Invalid Company Registration Number.' });
      }

      // Check if company subscription has expired
      const company = compCheck.rows[0];
      if (company.subscription_end) {
        const now = new Date();
        const expiry = db.parseSafeDate(company.subscription_end);
        if (expiry && expiry < now) {
          return res.status(403).json({ 
            error: 'Your company\'s Eazzio subscription has expired. Please contact your company administrator to renew the plan.' 
          });
        }
      }

      // Search users in the company database (routed automatically by middleware dbStorage)
      const result = await db.query('SELECT * FROM users WHERE email = $1', [email]);
      if (result.rows.length === 0) {
        return res.status(400).json({ error: 'Invalid registered mobile number for this company.' });
      }

      const user = result.rows[0];
      if (user.role !== 'telecaller') {
        return res.status(400).json({ error: 'Invalid role for mobile application login.' });
      }
      if (user.is_active === false) {
        return res.status(403).json({ error: 'Your account has been deactivated by your administrator.' });
      }

      // Update status to online in company database
      await db.query(
        `UPDATE users
         SET status_changed_at = CASE WHEN status <> $1 THEN CURRENT_TIMESTAMP ELSE status_changed_at END,
             status = $1, last_active_at = CURRENT_TIMESTAMP
         WHERE id = $2`,
        ['online', user.id]
      );

      // Create notification in company database and trigger real-time SSE stream
      try {
        const notificationController = require('./notificationController');
        await notificationController.createNotification(
          `Telecaller ${user.name} went online`,
          companyRegNum
        );
      } catch (err) {
        console.error('Error logging online notification:', err);
      }

      // Ensure session exists for today in company database
      const today = getTrackingDate();
      const sessionCheck = await db.query(
        'SELECT * FROM telecaller_sessions WHERE telecaller_id = $1 AND date = $2',
        [user.id, today]
      );
      if (sessionCheck.rows.length === 0) {
        try {
          await db.query(
            'INSERT INTO telecaller_sessions (telecaller_id, date) VALUES ($1, $2)',
            [user.id, today]
          );
        } catch (insertErr) {
          // Ignore unique constraint violation (session already exists)
          console.log(`[Session] Session already exists for telecaller ID ${user.id} on date ${today}`);
        }
      }

      // Register/update device for telecaller
      let deviceId = null;
      if (deviceUid) {
        try {
          deviceId = await upsertDevice({ userId: user.id, deviceUid, platform, deviceName, appVersion });
        } catch (devErr) {
          console.error('Device upsert error:', devErr);
        }
      }

      // Generate short-lived access token + long-lived rotating refresh token
      if (isSingleSessionEnabled()) {
        await revokeUserRefreshTokens({
          userId: user.id,
          companyRegNum,
          role: user.role
        });
      }
      const token = signAccessToken({ id: user.id, name: user.name, email: user.email, role: user.role, companyRegNum, deviceId });
      const { rawToken: refreshToken } = await createRefreshTokenRecord({
        userId: user.id,
        companyRegNum,
        role: user.role,
        deviceId
      });

      // Save token to database for single device session verification
      await db.query('UPDATE users SET current_token = $1 WHERE id = $2', [token, user.id]);

      return res.json({
        token,
        refreshToken,
        expiresIn: ACCESS_TOKEN_SECONDS,
        deviceId,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          status: 'online',
          companyRegNum
        }
      });
    }

    // Case 2: Web Login (Eazzio Admin or Company Admin)
    // Check if Eazzio Admin (email is tellecaller111@eazzio.com)
    if (email === 'tellecaller111@eazzio.com') {
      const result = await db.queryMain('SELECT * FROM users WHERE email = $1', [email]);
      if (result.rows.length === 0) {
        return res.status(400).json({ error: 'Invalid email or password.' });
      }

      const user = result.rows[0];
      if (!password) {
        return res.status(400).json({ error: 'Please provide password.' });
      }

      const isMatch = await bcrypt.compare(password, user.password_hash);
      if (!isMatch) {
        return res.status(400).json({ error: 'Invalid email or password.' });
      }

      const token = signAccessToken({ id: user.id, name: user.name, email: user.email, role: 'admin', companyRegNum: null });
      const { rawToken: refreshToken } = await createRefreshTokenRecord({
        userId: user.id,
        companyRegNum: null,
        role: 'admin',
        deviceId: null
      });
      setRefreshCookie(res, req, refreshToken);

      return res.json({
        token,
        refreshToken,
        expiresIn: ACCESS_TOKEN_SECONDS,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: 'admin',
          companyRegNum: null
        }
      });
    }

    // Check if Company Admin (admin email matches registered companies)
    const compCheck = await db.queryMain('SELECT * FROM companies WHERE admin_email = $1', [email]);
    if (compCheck.rows.length === 0) {
      return res.status(400).json({ error: 'Invalid email or password.' });
    }

    const company = compCheck.rows[0];
    if (!password) {
      return res.status(400).json({ error: 'Please provide password.' });
    }

    const isMatch = await bcrypt.compare(password, company.admin_password_hash);
    if (!isMatch) {
      return res.status(400).json({ error: 'Invalid email or password.' });
    }

    // Check if demo trial company has expired or needs IP tracking update
    if (company.reg_num && company.reg_num.startsWith('EAZ-DEMO-')) {
      if (company.subscription_end) {
        const now = new Date();
        const expiry = db.parseSafeDate(company.subscription_end);
        if (expiry && expiry < now) {
          return res.status(403).json({
            error: 'free_trial_already_used',
            message: 'Your free trial has expired. Please purchase a subscription to continue using Eazzio Auto Dialer.'
          });
        }
      }

      const rawIp = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || req.connection?.remoteAddress || '';
      const clientIp = rawIp.replace(/^::ffff:/, '');
      if (clientIp && !company.ip_address) {
        try {
          await db.queryMain('UPDATE companies SET ip_address = $1 WHERE id = $2', [clientIp, company.id]);
        } catch (ipErr) { /* ignore */ }
      }
    }

    // Generate short-lived access token + rotating refresh token
    const token = signAccessToken({
      id: 1,
      name: company.name + ' Admin',
      email: company.admin_email,
      role: 'admin',
      companyRegNum: company.reg_num
    });
    const { rawToken: refreshToken } = await createRefreshTokenRecord({
      userId: 1,
      companyRegNum: company.reg_num,
      role: 'admin',
      deviceId: null
    });
    setRefreshCookie(res, req, refreshToken);

    return res.json({
      token,
      refreshToken,
      expiresIn: ACCESS_TOKEN_SECONDS,
      user: {
        id: 1,
        name: company.name + ' Admin',
        email: company.admin_email,
        role: 'admin',
        companyRegNum: company.reg_num
      }
    });

  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Server error during login.' });
  }
};

// Register a new company and provision its isolated database schema
exports.registerCompany = async (req, res) => {
  const { name, nature, noOfTelecallers, email, password } = req.body;

  if (!name || !nature || !email || !password) {
    return res.status(400).json({ error: 'Please provide all required fields: name, nature, email, and password.' });
  }

  try {
    // 1. Check if company admin email already exists in master db companies table
    const companyExists = await db.queryMain('SELECT * FROM companies WHERE admin_email = $1', [email]);
    if (companyExists.rows.length > 0) {
      return res.status(400).json({ error: 'A company with this admin email is already registered.' });
    }

    // Also check if it's the reserved tellecaller111@eazzio.com email
    if (email === 'tellecaller111@eazzio.com') {
      return res.status(400).json({ error: 'This email is reserved for the platform administrator.' });
    }

    // 2. Generate a unique company registration number (e.g. EAZ-123456)
    let isUnique = false;
    let regNum = '';
    while (!isUnique) {
      const rand = Math.floor(100000 + Math.random() * 900000);
      regNum = `EAZ-${rand}`;
      const check = await db.queryMain('SELECT * FROM companies WHERE reg_num = $1', [regNum]);
      if (check.rows.length === 0) {
        isUnique = true;
      }
    }

    // 3. Hash the admin password
    const salt = await bcrypt.genSalt(10);
    const adminPasswordHash = await bcrypt.hash(password, salt);

    const numCallers = parseInt(noOfTelecallers) || 0;

    const now = new Date();
    const subscriptionStart = now.toISOString();
    const end = new Date(now);
    end.setDate(end.getDate() + 30);
    const subscriptionEnd = end.toISOString();

    // 4. Insert company into master db companies table
    await db.queryMain(
      'INSERT INTO companies (name, nature, no_of_telecallers, reg_num, admin_email, admin_password_hash, admin_plain_password, price_per_telecaller, plan_type, subscription_start, subscription_end) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)',
      [name, nature, numCallers, regNum, email, adminPasswordHash, password, 59, 'monthly', subscriptionStart, subscriptionEnd]
    );

    // 5. Provision the isolated database schema for the company
    await db.initializeCompanySchema(regNum, name, email, adminPasswordHash, password);

    res.status(201).json({
      success: true,
      regNum,
      message: 'Company registered successfully. You can now use your credentials and registration number to log in.'
    });
  } catch (error) {
    console.error('Register company error:', error);
    res.status(500).json({ error: 'Server error during company registration.' });
  }
};

// Register a new demo company (1 week trial working mode)
exports.registerDemoCompany = async (req, res) => {
  const { name, email, password, macAddress, companyName: inputCompanyName, nature: inputNature } = req.body;

  if (!name || !email) {
    return res.status(400).json({ error: 'Please provide both name and email.' });
  }

  try {
    // Extract client IP address
    const rawIp = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || req.connection?.remoteAddress || '';
    const clientIp = rawIp.replace(/^::ffff:/, '');

    // Check if company admin email already exists in master db companies table
    const companyExists = await db.queryMain('SELECT * FROM companies WHERE admin_email = $1', [email]);
    if (companyExists.rows.length > 0) {
      return res.status(400).json({ error: 'A company with this admin email is already registered.' });
    }

    // Check MAC Address & Client IP Address lock for free trial demo accounts
    if (macAddress || clientIp) {
      const checkLock = await db.queryMain(
        "SELECT * FROM companies WHERE ((mac_address IS NOT NULL AND mac_address = $1) OR (ip_address IS NOT NULL AND ip_address = $2)) AND reg_num LIKE 'EAZ-DEMO-%'",
        [macAddress || 'NO_MAC_GIVEN', clientIp || 'NO_IP_GIVEN']
      );
      if (checkLock.rows.length > 0) {
        return res.status(403).json({
          error: 'free_trial_already_used',
          message: 'A free trial has already been used on this device or IP network. Please purchase a subscription to continue.'
        });
      }
    }

    // Generate a unique company registration number with EAZ-DEMO- prefix
    let isUnique = false;
    let regNum = '';
    while (!isUnique) {
      const rand = Math.floor(100000 + Math.random() * 900000);
      regNum = `EAZ-DEMO-${rand}`;
      const check = await db.queryMain('SELECT * FROM companies WHERE reg_num = $1', [regNum]);
      if (check.rows.length === 0) {
        isUnique = true;
      }
    }

    const companyName = inputCompanyName || `${name}'s Demo Company`;
    const companyNature = inputNature || 'Demo Workspace';
    const defaultPassword = password || 'demopassword123';
    const salt = await bcrypt.genSalt(10);
    const adminPasswordHash = await bcrypt.hash(defaultPassword, salt);

    // Set subscription_end to 7 days from now (1 week)
    const now = new Date();
    const expiry = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000); // 7 days
    
    // Postgres format (YYYY-MM-DD HH:MM:SS)
    const formattedExpiry = expiry.toISOString().replace('T', ' ').substring(0, 19);

    // Insert company into master db with mac_address and ip_address
    await db.queryMain(
      'INSERT INTO companies (name, nature, no_of_telecallers, reg_num, admin_email, admin_password_hash, admin_plain_password, price_per_telecaller, subscription_start, subscription_end, plan_type, mac_address, ip_address) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP, $9, $10, $11, $12)',
      [companyName, companyNature, 1, regNum, email, adminPasswordHash, defaultPassword, 0, formattedExpiry, 'demo', macAddress || null, clientIp || null]
    );

    // Provision the isolated database schema
    await db.initializeCompanySchema(regNum, companyName, email, adminPasswordHash, defaultPassword);

    const user = {
      id: 1,
      name: companyName + ' Admin',
      email,
      role: 'admin',
      companyRegNum: regNum
    };
    const token = signAccessToken(user);
    const { rawToken: refreshToken } = await createRefreshTokenRecord({
      userId: user.id,
      companyRegNum: regNum,
      role: user.role,
      deviceId: null
    });
    setRefreshCookie(res, req, refreshToken);

    res.status(201).json({
      success: true,
      token,
      refreshToken,
      expiresIn: ACCESS_TOKEN_SECONDS,
      user
    });

  } catch (error) {
    console.error('Register demo company error:', error);
    res.status(500).json({ error: 'Server error during demo registration: ' + error.message });
  }
};

// Get list of all registered companies (Eazzio Admin only)
exports.getCompanies = async (req, res) => {
  // Safety check: ensure Eazzio Admin (not a company admin)
  if (req.user.companyRegNum !== null) {
    return res.status(403).json({ error: 'Access forbidden. Only super administrators can access company details.' });
  }

  try {
    const result = await db.queryMain('SELECT id, name, nature, no_of_telecallers, reg_num, admin_email, admin_plain_password, price_per_telecaller, edit_count, plan_type, subscription_start, subscription_end, created_at FROM companies ORDER BY created_at DESC');
    const companies = result.rows;

    // Dynamically fetch actual telecallers created in each tenant database
    for (const comp of companies) {
      comp.telecaller_count = await db.getCompanyTelecallerCount(comp.reg_num);
    }

    res.json(companies);
  } catch (error) {
    console.error('Get companies error:', error);
    res.status(500).json({ error: 'Server error fetching companies.' });
  }
};

// Get superadmin dashboard metrics
exports.getSuperadminStats = async (req, res) => {
  // Safety check: ensure Eazzio Admin
  if (req.user.companyRegNum !== null) {
    return res.status(403).json({ error: 'Access forbidden. Only super administrators can access platform metrics.' });
  }

  try {
    const companiesResult = await db.queryMain('SELECT reg_num, edit_count, plan_type, no_of_telecallers, call_recording_enabled, call_recording_end_date FROM companies');
    const companies = companiesResult.rows;

    const totalCompanies = companies.length;
    let totalTelecallers = 0;
    let totalCharge = 0;

    // Count actual telecallers created in each tenant database
    for (const comp of companies) {
      const count = await db.getCompanyTelecallerCount(comp.reg_num);
      totalTelecallers += count;

      const plan = comp.plan_type || 'monthly';
      const seats = comp.no_of_telecallers || 0;
      let subscriptionCharge = 0;
      if (plan === 'basic') {
        subscriptionCharge = seats * 29 * 12;
      } else if (plan === 'starter') {
        subscriptionCharge = seats * 49 * 12;
      } else if (plan === 'growth') {
        subscriptionCharge = seats * 99 * 12;
      } else if (plan === 'demo') {
        subscriptionCharge = 0;
      } else if (plan === 'annual') {
        subscriptionCharge = seats * 49 * 12;
      } else {
        subscriptionCharge = seats * 59;
      }
      totalCharge += subscriptionCharge;

      const edits = comp.edit_count || 0;
      const editCharge = Math.max(0, edits - 3) * 20;
      totalCharge += editCharge;

      // Add call recording add-on charge if active
      if (comp.call_recording_enabled === 1 && comp.call_recording_end_date) {
        const now = new Date();
        const expiry = db.parseSafeDate(comp.call_recording_end_date);
        if (expiry && expiry >= now) {
          if (plan === 'starter' || plan === 'monthly') {
            totalCharge += 3999;
          } else if (plan === 'growth' || plan === 'annual') {
            totalCharge += 0;
          } else {
            totalCharge += 3999;
          }
        }
      }
    }

    res.json({
      totalCompanies,
      totalTelecallers,
      totalCharge
    });
  } catch (error) {
    console.error('Get superadmin stats error:', error);
    res.status(500).json({ error: 'Server error retrieving platform metrics.' });
  }
};

// Per-user status update lock to prevent concurrent duplicate notifications
const _statusUpdateLocks = new Map();

async function acquireUserStatusLock(userId) {
  // If a lock chain exists, queue behind it
  const existingLock = _statusUpdateLocks.get(userId) || Promise.resolve();
  let releaseLock;
  const newLock = new Promise((resolve) => { releaseLock = resolve; });
  _statusUpdateLocks.set(userId, existingLock.then(() => newLock));
  await existingLock;
  return releaseLock;
}

// Update Telecaller Status
exports.updateStatus = async (req, res) => {
  const { status } = req.body;
  const userId = req.user.id;
  const userName = req.user.name;
  const userRole = req.user.role;

  const validStatuses = ['online', 'offline', 'break', 'calling'];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ error: 'Invalid status value.' });
  }

  // Acquire per-user lock so concurrent requests are serialized
  const releaseLock = await acquireUserStatusLock(userId);

  try {
    // Read current status inside the lock
    const currentResult = await db.query('SELECT status FROM users WHERE id = $1', [userId]);
    const currentStatus = currentResult.rows.length > 0 ? currentResult.rows[0].status : null;

    // Record delta since last active timestamp before transitioning to new status
    try {
      const callLogController = require('./callLogController');
      await callLogController.recordTelemetryDelta(userId);
    } catch (telemetryErr) {
      console.error('Failed to record telemetry delta on status change:', telemetryErr);
    }

    // Always update the timestamp, but only log notifications on actual transitions
    await db.query(
      `UPDATE users
       SET status_changed_at = CASE WHEN status <> $1 THEN CURRENT_TIMESTAMP ELSE status_changed_at END,
           status = $1, last_active_at = CURRENT_TIMESTAMP
       WHERE id = $2`,
      [status, userId]
    );

    // Create notifications for online/offline transitions only when status actually changed
    if (userRole === 'telecaller' && currentStatus !== status) {
      if (status === 'online' || status === 'offline') {
        try {
          const notificationController = require('./notificationController');
          await notificationController.createNotification(
            `Telecaller ${userName} went ${status}`,
            req.user.companyRegNum
          );
        } catch (err) {
          console.error('Error logging status transition notification:', err);
        }
      }
    }

    res.json({ success: true, status });
  } catch (error) {
    console.error('Status update error:', error);
    res.status(500).json({ error: 'Server error updating status.' });
  } finally {
    releaseLock();
  }
};

// Get current logged in user details
exports.getMe = async (req, res) => {
  try {
    const regNum = req.user.companyRegNum;
    let result;
    
    // Case 1: Company Admin (details stored in companies table in master database)
    if (regNum && req.user.role === 'admin') {
      const compRes = await db.queryMain('SELECT id, name, admin_email, reg_num, edit_count, subscription_end, plan_type, no_of_telecallers, call_recording_enabled, call_recording_end_date, work_time_limit_hours, talk_time_limit_hours, proxy_limit_minutes FROM companies WHERE reg_num = $1', [regNum]);
      if (compRes.rows.length === 0) {
        return res.status(404).json({ error: 'Company admin not found.' });
      }
      const company = compRes.rows[0];
      const user = {
        id: company.id,
        name: company.name + ' Admin',
        email: company.admin_email,
        role: 'admin',
        status: 'online',
        companyRegNum: company.reg_num,
        editCount: company.edit_count || 0,
        subscriptionEnd: company.subscription_end || null,
        planType: company.plan_type || 'monthly',
        noOfTelecallers: company.no_of_telecallers || 0,
        callRecordingEndDate: company.call_recording_end_date || null,
        callRecordingEnabled: false,
        workTimeLimitHours: company.work_time_limit_hours !== undefined && company.work_time_limit_hours !== null ? company.work_time_limit_hours : 8,
        talkTimeLimitHours: company.talk_time_limit_hours !== undefined && company.talk_time_limit_hours !== null ? company.talk_time_limit_hours : 4,
        proxyLimitMinutes: company.proxy_limit_minutes !== undefined && company.proxy_limit_minutes !== null ? company.proxy_limit_minutes : 10
      };
      
      if (company.call_recording_enabled === 1 && user.callRecordingEndDate) {
        const now = new Date();
        const expiry = db.parseSafeDate(user.callRecordingEndDate);
        if (expiry && expiry >= now) {
          user.callRecordingEnabled = true;
        }
      }
      return res.json(user);
    }

    // Case 2: Superadmin (details stored in users table in master database)
    if (req.user.role === 'admin' && !regNum) {
      result = await db.queryMain('SELECT id, name, email, role, status, profile_photo FROM users WHERE id = $1', [req.user.id]);
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Superadmin not found.' });
      }
      const user = result.rows[0];
      user.companyRegNum = null;
      return res.json(user);
    }

    // Case 3: Telecaller (details stored in users table in company isolated schema)
    await db.dbStorage.run({ companyRegNum: regNum }, async () => {
      result = await db.query('SELECT id, name, email, role, status, profile_photo FROM users WHERE id = $1', [req.user.id]);
    });

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found.' });
    }
    const user = result.rows[0];
    user.companyRegNum = regNum !== undefined ? regNum : null;

    let workTimeLimitHours = 8;
    let talkTimeLimitHours = 4;
    let proxyLimitMinutes = 10;
    let planType = 'monthly';
    let callRecordingEnabled = false;
    let callRecordingEndDate = null;
    if (regNum) {
      const compRes = await db.queryMain('SELECT work_time_limit_hours, talk_time_limit_hours, proxy_limit_minutes, plan_type, call_recording_enabled, call_recording_end_date FROM companies WHERE reg_num = $1', [regNum]);
      if (compRes.rows.length > 0) {
        const company = compRes.rows[0];
        workTimeLimitHours = company.work_time_limit_hours !== undefined && company.work_time_limit_hours !== null ? company.work_time_limit_hours : 8;
        talkTimeLimitHours = company.talk_time_limit_hours !== undefined && company.talk_time_limit_hours !== null ? company.talk_time_limit_hours : 4;
        proxyLimitMinutes = company.proxy_limit_minutes !== undefined && company.proxy_limit_minutes !== null ? company.proxy_limit_minutes : 10;
        planType = company.plan_type || 'monthly';
        callRecordingEndDate = company.call_recording_end_date || null;
        
        if (planType === 'growth') {
          callRecordingEnabled = true;
        } else if (planType === 'starter' && company.call_recording_enabled === 1 && callRecordingEndDate) {
          const now = new Date();
          const expiry = db.parseSafeDate(callRecordingEndDate);
          if (expiry && expiry >= now) {
            callRecordingEnabled = true;
          }
        }
      }
    }
    user.workTimeLimitHours = workTimeLimitHours;
    user.talkTimeLimitHours = talkTimeLimitHours;
    user.proxyLimitMinutes = proxyLimitMinutes;
    user.planType = planType;
    user.callRecordingEnabled = callRecordingEnabled;

    res.json(user);
  } catch (error) {
    console.error('GetMe error:', error);
    res.status(500).json({ error: 'Server error.' });
  }
};

// Delete User (full cascade — removes all linked data)
exports.deleteUser = async (req, res) => {
  const { id } = req.params;
  const fs = require('fs');
  const path = require('path');

  try {
    // 1. Confirm user exists and is not admin
    const userResult = await db.query('SELECT * FROM users WHERE id = $1', [id]);
    if (userResult.rows.length === 0) {
      return res.status(404).json({ error: 'User not found.' });
    }
    const user = userResult.rows[0];
    if (user.role === 'admin') {
      return res.status(400).json({ error: 'Cannot delete administrator account.' });
    }

    // 2. Fetch all call logs for this telecaller to delete recording files
    const callLogsResult = await db.query(
      'SELECT id, recording_url FROM call_logs WHERE telecaller_id = $1',
      [id]
    );
    for (const log of callLogsResult.rows) {
      if (log.recording_url) {
        try {
          const filePath = path.join(__dirname, '..', log.recording_url.replace(/^\/uploads\//, 'uploads/'));
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            console.log(`Deleted recording file: ${filePath}`);
          }
        } catch (fileErr) {
          console.warn(`Could not delete recording file: ${fileErr.message}`);
        }
      }
    }

    // 3. Delete all call logs made by this telecaller
    await db.query('DELETE FROM call_logs WHERE telecaller_id = $1', [id]);

    // 4. Delete all session/telemetry records
    await db.query('DELETE FROM telecaller_sessions WHERE telecaller_id = $1', [id]);

    // 5. Unassign their contacts — reset back to pending so they can be re-allotted
    await db.query(
      "UPDATE contacts SET assigned_to = NULL, status = 'pending' WHERE assigned_to = $1",
      [id]
    );

    // 6. Revoke any refresh tokens for this deleted telecaller
    await revokeUserRefreshTokens({ userId: parseInt(id, 10), companyRegNum: req.user.companyRegNum, role: 'telecaller' });

    // 7. Finally delete the user (Note: Deletion is free and does NOT increment company's edit_count)
    await db.query('DELETE FROM users WHERE id = $1', [id]);

    res.json({
      message: `Telecaller '${user.name}' and all their data (${callLogsResult.rows.length} call logs, sessions, contact assignments) deleted successfully.`
    });
  } catch (error) {
    console.error('Delete user error:', error);
    res.status(500).json({ error: 'Server error deleting user.' });
  }
};

// Get all telecallers with credentials (Admin only)
exports.getTelecallers = async (req, res) => {
  try {
    const result = await db.query(
      'SELECT id, name, email, plain_password, status, salary, created_at FROM users WHERE role = $1 ORDER BY created_at DESC',
      ['telecaller']
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Get telecallers credentials error:', error);
    res.status(500).json({ error: 'Server error fetching telecallers.' });
  }
};

// Delete Company and its isolated database (Superadmin only)
exports.deleteCompany = async (req, res) => {
  if (req.user.companyRegNum !== null) {
    return res.status(403).json({ error: 'Access forbidden. Only super administrators can delete companies.' });
  }

  const { id } = req.params;

  try {
    const compResult = await db.queryMain('SELECT reg_num, name FROM companies WHERE id = $1', [id]);
    if (compResult.rows.length === 0) {
      return res.status(404).json({ error: 'Company not found.' });
    }

    const { reg_num, name } = compResult.rows[0];

    // 1. Drop Postgres Schema
    try {
      const client = await db.pgPool.connect();
      try {
        await client.query(`DROP SCHEMA IF EXISTS "company_${reg_num}" CASCADE`);
        console.log(`[Database] Dropped Postgres schema company_${reg_num}`);
      } finally {
        client.release();
      }
    } catch (pgErr) {
      console.error(`[Database] Failed to drop schema company_${reg_num}:`, pgErr.message);
    }

    // 2. Delete from master companies table
    await db.queryMain('DELETE FROM companies WHERE id = $1', [id]);

    res.json({ message: `Company '${name}' and its database deleted successfully.` });
  } catch (error) {
    console.error('Delete company error:', error);
    res.status(500).json({ error: 'Server error deleting company.' });
  }
};

// Get list of telecallers for a specific company (Superadmin only)
exports.getCompanyTelecallers = async (req, res) => {
  if (req.user.companyRegNum !== null) {
    return res.status(403).json({ error: 'Access forbidden. Only super administrators can access company telecallers.' });
  }

  const { regNum } = req.params;

  try {
    await db.dbStorage.run({ companyRegNum: regNum }, async () => {
      const result = await db.query(`
        SELECT 
          u.id, 
          u.name, 
          u.email, 
          u.salary,
          u.status, 
          u.created_at,
          COALESCE(cl.connected_count, 0) as connected_count,
          COALESCE(cl.non_connected_count, 0) as non_connected_count,
          COALESCE(cl.received_count, 0) as received_count,
          COALESCE(cl.missed_count, 0) as missed_count
        FROM users u
        LEFT JOIN (
          SELECT 
            telecaller_id,
            COUNT(CASE WHEN call_status = 'connected' THEN 1 END) as connected_count,
            COUNT(CASE WHEN call_status = 'non-connected' THEN 1 END) as non_connected_count,
            COUNT(CASE WHEN call_status = 'received' THEN 1 END) as received_count,
            COUNT(CASE WHEN call_status = 'missed' THEN 1 END) as missed_count
          FROM call_logs
          WHERE ${db.dbType === 'postgres' ? 'called_at::date = CURRENT_DATE' : "date(called_at) = CURRENT_DATE"}
          GROUP BY telecaller_id
        ) cl ON u.id = cl.telecaller_id
        WHERE u.role = 'telecaller'
        ORDER BY u.created_at DESC
      `);
      res.json(result.rows);
    });
  } catch (error) {
    console.error('Get company telecallers error:', error);
    res.status(500).json({ error: 'Server error retrieving company telecallers.' });
  }
};

// Register telecallers in bulk (Admin only) — enforces telecaller cap
exports.registerBulk = async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Access forbidden. Only administrators can register telecallers.' });
  }

  const { telecallers } = req.body;
  if (!telecallers || !Array.isArray(telecallers) || telecallers.length === 0) {
    return res.status(400).json({ error: 'Please provide an array of telecallers.' });
  }

  const registered = [];
  const errors = [];
  const bcrypt = require('bcryptjs');

  try {
    const currentCount = await db.getCompanyTelecallerCount(req.user.companyRegNum);

    if (req.user.companyRegNum && req.user.companyRegNum.startsWith('EAZ-DEMO-')) {
      if (currentCount + telecallers.length > 1) {
        return res.status(403).json({ error: 'please take subscription' });
      }
    }

    // Fetch allowed telecaller limit and current count for this company
    let allowedLimit = null;
    let pricePerCaller = 49;
    if (req.user.companyRegNum) {
      const compData = await db.queryMain('SELECT no_of_telecallers, price_per_telecaller, plan_type FROM companies WHERE reg_num = $1', [req.user.companyRegNum]);
      if (compData.rows.length > 0) {
        allowedLimit = compData.rows[0].no_of_telecallers || null;
        pricePerCaller = compData.rows[0].price_per_telecaller || 49;
      }
    }

    let addedCount = 0;
    for (const caller of telecallers) {
      const { name, email } = caller;
      if (!name || !email) {
        errors.push({ email: email || 'unknown', error: 'Missing name or mobile number.' });
        continue;
      }

      // Check if user exists in the active tenant database
      const userExists = await db.query('SELECT * FROM users WHERE email = $1', [email]);
      if (userExists.rows.length > 0) {
        errors.push({ email, error: 'User already exists.' });
        continue;
      }

      // Check if adding would exceed the allowed limit
      if (allowedLimit !== null && (currentCount + addedCount) >= allowedLimit) {
        // Extra telecaller — charge applies
        const compData = await db.queryMain('SELECT plan_type FROM companies WHERE reg_num = $1', [req.user.companyRegNum]);
        const planType = (compData.rows.length > 0 ? compData.rows[0].plan_type : 'monthly') || 'monthly';
        const rate = planType === 'annual' ? 49 * 12 : 59;
        const period = planType === 'annual' ? '/year' : '/month';
        errors.push({ email, error: `Telecaller limit of ${allowedLimit} reached. Adding extra telecallers requires ₹${rate}${period} per seat. Please add individually or update your subscription plan.` });
        continue;
      }

      const defaultPass = 'telecaller_nopassword';
      const salt = await bcrypt.genSalt(10);
      const passwordHash = await bcrypt.hash(defaultPass, salt);
      const itemSalaryCheck = parseOptionalSalary(item.salary);
      if (!itemSalaryCheck.valid) {
        errors.push({ email, error: itemSalaryCheck.error });
        continue;
      }

      await db.query(
        'INSERT INTO users (name, email, password_hash, plain_password, role, salary) VALUES ($1, $2, $3, $4, $5, $6)',
        [name, email, passwordHash, defaultPass, 'telecaller', itemSalaryCheck.value]
      );
      registered.push({ name, email, salary: itemSalaryCheck.value });
      addedCount++;
    }

    res.json({
      success: true,
      registeredCount: registered.length,
      registered,
      errors
    });
  } catch (error) {
    console.error('Bulk register error:', error);
    res.status(500).json({ error: 'Server error during bulk registration.' });
  }
};

// Edit telecaller details (Admin only)
exports.editTelecaller = async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Access forbidden. Only administrators can edit telecaller profiles.' });
  }

  const { id } = req.params;
  const { name, email, salary } = req.body; // email is mobile number login ID

  if (!name || !email) {
    return res.status(400).json({ error: 'Please provide both name and mobile number.' });
  }
  const salaryCheck = parseOptionalSalary(salary);
  if (!salaryCheck.valid) {
    return res.status(400).json({ error: salaryCheck.error });
  }

  try {
    // Check if another telecaller has the same mobile number/email in tenant DB
    const duplicate = await db.query('SELECT * FROM users WHERE email = $1 AND id != $2', [email, id]);
    if (duplicate.rows.length > 0) {
      return res.status(400).json({ error: 'Another user is already registered with this mobile number.' });
    }

    // Update the telecaller in the tenant database
    const updRes = await db.query(
      'UPDATE users SET name = $1, email = $2, salary = $3 WHERE id = $4 RETURNING id, name, email, salary',
      [name, email, salaryCheck.value, id]
    );

    // Increment edit_count for the company in master DB
    if (req.user.companyRegNum) {
      await db.queryMain(
        'UPDATE companies SET edit_count = COALESCE(edit_count, 0) + 1 WHERE reg_num = $1',
        [req.user.companyRegNum]
      );
      console.log(`[Database] Incremented edit_count for company: ${req.user.companyRegNum}`);
    }

    res.json({ success: true, message: 'Telecaller details updated successfully.', user: updRes.rows[0] || null });
  } catch (error) {
    console.error('Edit telecaller error:', error);
    res.status(500).json({ error: 'Server error during telecaller update.' });
  }
};

// Get company billing details (Admin only)
exports.getCompanyBillingDetails = async (req, res) => {
  if (!req.user.companyRegNum) {
    return res.status(400).json({ error: 'Not a company administrator account.' });
  }

  try {
    const compCheck = await db.queryMain('SELECT name, reg_num, edit_count, no_of_telecallers, plan_type, subscription_start, subscription_end, price_per_telecaller, call_recording_enabled, call_recording_end_date FROM companies WHERE reg_num = $1', [req.user.companyRegNum]);
    if (compCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Company not found.' });
    }
    const company = compCheck.rows[0];

    const telecallersResult = await db.query(
      "SELECT id, name, email, salary, status, created_at FROM users WHERE role = 'telecaller' ORDER BY created_at DESC"
    );

    res.json({
      name: company.name,
      regNum: company.reg_num,
      editCount: company.edit_count || 0,
      noOfTelecallers: company.no_of_telecallers || 0,
      planType: company.plan_type || 'monthly',
      subscriptionStart: company.subscription_start || null,
      subscriptionEnd: company.subscription_end || null,
      pricePerTelecaller: company.plan_type === 'basic' ? 29 : (company.plan_type === 'starter' ? 49 : (company.plan_type === 'growth' ? 99 : (company.plan_type === 'demo' ? 0 : (company.plan_type === 'annual' ? 49 : 59)))),
      callRecordingEnabled: company.call_recording_enabled === 1,
      callRecordingEndDate: company.call_recording_end_date || null,
      telecallers: telecallersResult.rows
    });
  } catch (error) {
    console.error('Get company billing details error:', error);
    res.status(500).json({ error: 'Server error retrieving company billing details.' });
  }
};

// Create Razorpay Order (Public) — supports basic (₹29/year), starter (₹49/year + ₹4788 call recording option), and growth (₹99/year with free call recording) plans
exports.createRazorpayOrder = async (req, res) => {
  const { noOfTelecallers, planType, includeCallRecording, isTrial, isDemo, trial, email, name } = req.body;
  if (!noOfTelecallers || isNaN(noOfTelecallers) || parseInt(noOfTelecallers) <= 0) {
    return res.status(400).json({ error: 'Please provide a valid number of telecallers.' });
  }

  const isTrialOrder = Boolean(isTrial || isDemo || trial || planType === 'demo' || planType === 'trial');
  const targetPlan = (isTrialOrder && (planType === 'demo' || planType === 'trial')) ? 'basic' : (planType || 'basic');
  const numCallers = parseInt(noOfTelecallers);
  let totalAmount = 0;
  let pricePerCaller = 0;
  let recordingCharge = 0;

  if (targetPlan === 'basic') {
    pricePerCaller = 29;
    totalAmount = numCallers * 29 * 12;
    // basic plan does not support call recording
  } else if (targetPlan === 'starter') {
    pricePerCaller = 49;
    totalAmount = numCallers * 49 * 12;
    if (includeCallRecording) {
      recordingCharge = 3999;
      totalAmount += recordingCharge;
    }
  } else if (targetPlan === 'growth') {
    pricePerCaller = 99;
    totalAmount = numCallers * 99 * 12;
    // call recording is free for growth plan
  } else {
    // legacy monthly/annual support
    const plan = targetPlan === 'annual' ? 'annual' : 'monthly';
    const MONTHLY_RATE = 59;
    const ANNUAL_RATE = 49;
    totalAmount = plan === 'annual' ? numCallers * ANNUAL_RATE * 12 : numCallers * MONTHLY_RATE;
    pricePerCaller = plan === 'annual' ? ANNUAL_RATE : MONTHLY_RATE;
    if (includeCallRecording) {
      recordingCharge = plan === 'annual' ? 399 : 49;
      totalAmount += recordingCharge;
    }
  }

  // Authorization Step Amount: ₹1 (100 paise) nominal token authorization fee for trial/demo orders as enforced by Razorpay API minimums, instead of charging full plan cost upfront
  const authorizationAmountInINR = isTrialOrder ? 1 : totalAmount;
  const amountInPaise = authorizationAmountInINR * 100; // Razorpay expects amount in paise

  try {
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (!keyId || !keySecret) {
      return res.status(500).json({ error: 'Razorpay API credentials are not configured on the server.' });
    }

    const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    
    // Optionally create/fetch Razorpay customer for autodebit mandate binding
    let customerId = null;
    if (email) {
      try {
        const custRes = await fetch('https://api.razorpay.com/v1/customers', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': authHeader
          },
          body: JSON.stringify({
            name: name || 'Eazzio Customer',
            email: email,
            fail_existing: 0
          })
        });
        if (custRes.ok) {
          const custData = await custRes.json();
          customerId = custData.id;
        }
      } catch (custErr) {
        console.log('[Razorpay] Customer creation skipped or existing:', custErr.message);
      }
    }

    // TASK 1: Detailed logging around Razorpay order creation call
    console.log('[Razorpay Order Creation Details]:', {
      timestamp: new Date().toISOString(),
      planType: targetPlan,
      requestedPlanType: planType,
      isTrialOrder,
      noOfTelecallers: numCallers,
      includeCallRecording: Boolean(includeCallRecording),
      pricePerCallerINR: pricePerCaller,
      authorizationAmountINR: authorizationAmountInINR,
      authorizationAmountPaise: amountInPaise,
      futureRecurringAmountINR: totalAmount,
      currency: 'INR',
      customerId
    });
    
    const razorpayPayload = {
      amount: amountInPaise,
      currency: 'INR',
      receipt: `${isTrialOrder ? 'trial_' : 'rcpt_'}${Date.now()}`,
      notes: {
        plan_id: targetPlan,
        is_trial: isTrialOrder ? 'true' : 'false',
        authorization_amount: `INR ${authorizationAmountInINR}`,
        future_recurring_amount: `INR ${totalAmount}`,
        plan_schedule: `Annual ${targetPlan.toUpperCase()} Plan (₹${pricePerCaller}/seat/year)`
      }
    };

    console.log(`[Razorpay] Sending API Payload to https://api.razorpay.com/v1/orders:`, JSON.stringify(razorpayPayload, null, 2));

    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authHeader
      },
      body: JSON.stringify(razorpayPayload)
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[Razorpay] Order creation failed:', errorText);
      throw new Error(`Razorpay API responded with status ${response.status}: ${errorText}`);
    }

    const orderData = await response.json();
    console.log(`[Razorpay] Order created successfully: ID = ${orderData.id}, Amount = ${orderData.amount} paise (INR ${orderData.amount / 100}), Status = ${orderData.status}`);

    res.json({
      orderId: orderData.id,
      amount: orderData.amount,
      keyId: keyId,
      customerId: customerId,
      plan: targetPlan,
      pricePerCaller,
      totalAmount,
      isTrial: isTrialOrder,
      authorizationAmount: authorizationAmountInINR,
      recurringAmount: totalAmount
    });
  } catch (error) {
    console.error('Create Razorpay order error:', error);
    res.status(500).json({ error: 'Server error creating payment order: ' + error.message });
  }
};

// Create Razorpay Order for Edit Surcharge — ₹20 per edit after 3 free edits (Admin only)
exports.createRazorpayEditOrder = async (req, res) => {
  // Only company admins can call this
  if (!req.user.companyRegNum) {
    return res.status(403).json({ error: 'Only company administrators can pay edit surcharge.' });
  }

  const EDIT_SURCHARGE = 20; // ₹20 per edit after 3 free edits
  const amountInPaise = EDIT_SURCHARGE * 100; // Razorpay expects paise

  try {
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (!keyId || !keySecret) {
      return res.status(500).json({ error: 'Razorpay API credentials are not configured on the server.' });
    }

    const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');

    console.log(`[Razorpay] Creating edit surcharge order: INR ${EDIT_SURCHARGE} for company ${req.user.companyRegNum}`);

    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authHeader
      },
      body: JSON.stringify({
        amount: amountInPaise,
        currency: 'INR',
        receipt: `edit_${req.user.companyRegNum}_${Date.now()}`
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[Razorpay] Edit order creation failed:', errorText);
      throw new Error(`Razorpay API responded with status ${response.status}: ${errorText}`);
    }

    const orderData = await response.json();
    console.log(`[Razorpay] Edit surcharge order created: ${orderData.id}`);

    res.json({
      orderId: orderData.id,
      amount: orderData.amount,
      keyId: keyId
    });
  } catch (error) {
    console.error('Create Razorpay edit order error:', error);
    res.status(500).json({ error: 'Server error creating edit payment order: ' + error.message });
  }
};

// Verify Payment and Register Company (Public)
exports.registerCompanyWithPayment = async (req, res) => {
  const { 
    name, nature, noOfTelecallers, email, password, planType, includeCallRecording,
    razorpay_order_id, razorpay_payment_id, razorpay_signature 
  } = req.body;

  if (!name || !nature || !email || !password || !noOfTelecallers) {
    return res.status(400).json({ error: 'Please provide all required registration fields.' });
  }

  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return res.status(400).json({ error: 'Payment details are missing.' });
  }

  try {
    // 1. Verify Razorpay Signature
    const crypto = require('crypto');
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    
    if (!keySecret) {
      return res.status(500).json({ error: 'Razorpay credentials not configured.' });
    }

    const signatureText = razorpay_order_id + '|' + razorpay_payment_id;
    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(signatureText)
      .digest('hex');

    if (expectedSignature !== razorpay_signature) {
      console.warn('[Razorpay] Signature mismatch verification failed!');
      return res.status(400).json({ error: 'Payment verification signature mismatch. Registration aborted.' });
    }

    console.log('[Razorpay] Signature verified successfully. Finalizing registration...');

    // 2. Finalize Registration (Duplicate checks and database provisioning)
    // Check if company admin email already exists in master db companies table
    const companyExists = await db.queryMain('SELECT * FROM companies WHERE admin_email = $1', [email]);
    if (companyExists.rows.length > 0) {
      return res.status(400).json({ error: 'A company with this admin email is already registered.' });
    }

    if (email === 'tellecaller111@eazzio.com') {
      return res.status(400).json({ error: 'This email is reserved for the platform administrator.' });
    }

    // Generate a unique company registration number (e.g. EAZ-123456)
    let isUnique = false;
    let regNum = '';
    while (!isUnique) {
      const rand = Math.floor(100000 + Math.random() * 900000);
      regNum = `EAZ-${rand}`;
      const check = await db.queryMain('SELECT * FROM companies WHERE reg_num = $1', [regNum]);
      if (check.rows.length === 0) {
        isUnique = true;
      }
    }

    // Hash the admin password
    const bcrypt = require('bcryptjs');
    const salt = await bcrypt.genSalt(10);
    const adminPasswordHash = await bcrypt.hash(password, salt);

    const numCallers = parseInt(noOfTelecallers) || 0;
    let pricePerCaller = 0;
    let callRecordingEnabledValue = 0;

    if (planType === 'basic') {
      pricePerCaller = 29;
      callRecordingEnabledValue = 0;
    } else if (planType === 'starter') {
      pricePerCaller = 49;
      callRecordingEnabledValue = includeCallRecording ? 1 : 0;
    } else if (planType === 'growth') {
      pricePerCaller = 99;
      callRecordingEnabledValue = 1; // free & always enabled
    } else {
      // legacy support
      const plan = planType === 'annual' ? 'annual' : 'monthly';
      const MONTHLY_RATE = 59;
      const ANNUAL_RATE = 49;
      pricePerCaller = plan === 'annual' ? ANNUAL_RATE : MONTHLY_RATE;
      callRecordingEnabledValue = includeCallRecording ? 1 : 0;
    }

    // Calculate subscription dates
    const now = new Date();
    const subscriptionStart = now.toISOString();
    let subscriptionEnd;
    
    // basic, starter, growth are all annual plans
    if (planType === 'basic' || planType === 'starter' || planType === 'growth' || planType === 'annual') {
      const end = new Date(now);
      end.setFullYear(end.getFullYear() + 1);
      subscriptionEnd = end.toISOString();
    } else {
      const end = new Date(now);
      end.setMonth(end.getMonth() + 1);
      subscriptionEnd = end.toISOString();
    }

    // Insert company into master db companies table
    await db.queryMain(
      'INSERT INTO companies (name, nature, no_of_telecallers, reg_num, admin_email, admin_password_hash, admin_plain_password, price_per_telecaller, plan_type, subscription_start, subscription_end, edit_count, call_recording_enabled, call_recording_end_date) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)',
      [name, nature, numCallers, regNum, email, adminPasswordHash, password, pricePerCaller, planType, subscriptionStart, subscriptionEnd, 0, callRecordingEnabledValue, callRecordingEnabledValue === 1 ? subscriptionEnd : null]
    );

    // Provision the isolated database schema for the company
    await db.initializeCompanySchema(regNum, name, email, adminPasswordHash, password);

    res.status(201).json({
      success: true,
      regNum,
      plan,
      subscriptionEnd,
      message: 'Company registered successfully and payment verified! You can now log in.'
    });

  } catch (error) {
    console.error('Verify payment and register error:', error);
    res.status(500).json({ error: 'Server error during payment verification and registration: ' + error.message });
  }
};

// Verify Payment and Renew Company Subscription (Admin only)
exports.renewSubscriptionWithPayment = async (req, res) => {
  if (!req.user || !req.user.companyRegNum) {
    return res.status(403).json({ error: 'Only authenticated company administrators can renew subscriptions.' });
  }

  const { 
    noOfTelecallers, planType, includeCallRecording,
    razorpay_order_id, razorpay_payment_id, razorpay_signature 
  } = req.body;

  if (!noOfTelecallers || !planType) {
    return res.status(400).json({ error: 'Please provide number of telecallers and plan type.' });
  }

  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return res.status(400).json({ error: 'Payment verification details are missing.' });
  }

  try {
    // 1. Verify Razorpay Signature
    const crypto = require('crypto');
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    
    if (!keySecret) {
      return res.status(500).json({ error: 'Razorpay credentials not configured.' });
    }

    const signatureText = razorpay_order_id + '|' + razorpay_payment_id;
    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(signatureText)
      .digest('hex');

    if (expectedSignature !== razorpay_signature) {
      console.warn('[Razorpay] Renewal signature mismatch verification failed!');
      return res.status(400).json({ error: 'Payment verification signature mismatch. Renewal aborted.' });
    }

    const numCallers = parseInt(noOfTelecallers) || 0;
    let pricePerCaller = 0;
    let callRecordingEnabledValue = 0;

    if (planType === 'basic') {
      pricePerCaller = 29;
      callRecordingEnabledValue = 0;
    } else if (planType === 'starter') {
      pricePerCaller = 49;
      callRecordingEnabledValue = includeCallRecording ? 1 : 0;
    } else if (planType === 'growth') {
      pricePerCaller = 99;
      callRecordingEnabledValue = 1; // free & always enabled
    } else {
      // legacy support
      const plan = planType === 'annual' ? 'annual' : 'monthly';
      const MONTHLY_RATE = 59;
      const ANNUAL_RATE = 49;
      pricePerCaller = plan === 'annual' ? ANNUAL_RATE : MONTHLY_RATE;
      callRecordingEnabledValue = includeCallRecording ? 1 : 0;
    }

    // Calculate subscription dates from now
    const now = new Date();
    const subscriptionStart = now.toISOString();
    let subscriptionEnd;
    
    // basic, starter, growth are all annual plans
    if (planType === 'basic' || planType === 'starter' || planType === 'growth' || planType === 'annual') {
      const end = new Date(now);
      end.setFullYear(end.getFullYear() + 1);
      subscriptionEnd = end.toISOString();
    } else {
      const end = new Date(now);
      end.setMonth(end.getMonth() + 1);
      subscriptionEnd = end.toISOString();
    }

    const oldRegNum = req.user.companyRegNum;
    const isDemo = oldRegNum.startsWith('EAZ-DEMO-');
    let finalRegNum = oldRegNum;

    // 2. If upgrading from demo, generate a new normal registration number and rename the database
    if (isDemo) {
      let isUnique = false;
      while (!isUnique) {
        const rand = Math.floor(100000 + Math.random() * 900000);
        finalRegNum = `EAZ-${rand}`;
        const check = await db.queryMain('SELECT * FROM companies WHERE reg_num = $1', [finalRegNum]);
        if (check.rows.length === 0) {
          isUnique = true;
        }
      }

      // Rename the PostgreSQL schema (demo → normal)
      const oldSchema = `company_${oldRegNum}`;
      const newSchema = `company_${finalRegNum}`;
      const client = await db.pgPool.connect();
      try {
        await client.query(`ALTER SCHEMA "${oldSchema}" RENAME TO "${newSchema}"`);
        console.log(`[Database] Renamed PostgreSQL schema from ${oldSchema} to ${newSchema}`);
      } finally {
        client.release();
      }

      // Update company in master DB — change reg_num + plan data in one query
      await db.queryMain(
        `UPDATE companies
         SET reg_num = $1,
             no_of_telecallers = $2,
             plan_type = $3,
             price_per_telecaller = $4,
             subscription_start = $5,
             subscription_end = $6,
             call_recording_enabled = CASE WHEN $7 = 1 THEN 1 ELSE call_recording_enabled END,
             call_recording_end_date = CASE WHEN $7 = 1 THEN $6 ELSE call_recording_end_date END
         WHERE reg_num = $8`,
        [finalRegNum, numCallers, planType, pricePerCaller, subscriptionStart, subscriptionEnd, callRecordingEnabledValue, oldRegNum]
      );

      // Update support tickets with the new company registration code
      try {
        await db.queryMain(
          'UPDATE support_tickets SET company_reg_num = $1 WHERE company_reg_num = $2',
          [finalRegNum, oldRegNum]
        );
      } catch (ticketErr) {
        console.error('Error updating support tickets registration number:', ticketErr);
      }
    } else {
      // Regular renewal — just update plan data
      await db.queryMain(
        `UPDATE companies
         SET no_of_telecallers = $1,
             plan_type = $2,
             price_per_telecaller = $3,
             subscription_start = $4,
             subscription_end = $5,
             call_recording_enabled = CASE WHEN $6 = 1 THEN 1 ELSE call_recording_enabled END,
             call_recording_end_date = CASE WHEN $6 = 1 THEN $5 ELSE call_recording_end_date END
         WHERE reg_num = $7`,
        [numCallers, planType, pricePerCaller, subscriptionStart, subscriptionEnd, callRecordingEnabledValue, oldRegNum]
      );
    }

    // 3. Issue a new access token + rotating refresh token (with updated companyRegNum if demo was upgraded)
    const newPayload = {
      id: req.user.id,
      name: req.user.name,
      email: req.user.email,
      role: req.user.role,
      companyRegNum: finalRegNum
    };
    const newToken = signAccessToken(newPayload);

    if (isDemo) {
      await db.queryMain(
        'UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND company_reg_num = $2 AND revoked_at IS NULL',
        [req.user.id, oldRegNum]
      );
    }
    const { rawToken: newRefreshToken } = await createRefreshTokenRecord({
      userId: req.user.id,
      companyRegNum: finalRegNum,
      role: req.user.role,
      deviceId: null
    });
    setRefreshCookie(res, req, newRefreshToken);

    res.json({
      success: true,
      plan: planType,
      subscriptionEnd,
      newRegNum: finalRegNum,
      token: newToken,
      refreshToken: newRefreshToken,
      expiresIn: ACCESS_TOKEN_SECONDS,
      message: isDemo
        ? `Demo account successfully upgraded! Your new registration code is ${finalRegNum}.`
        : 'Subscription renewed successfully!'
    });

  } catch (error) {
    console.error('Renew subscription error:', error);
    res.status(500).json({ error: 'Server error during subscription renewal: ' + error.message });
  }
};

// Create Razorpay Order for adding 1 extra telecaller seat (Admin only)
exports.createRazorpayExtraTelecallerOrder = async (req, res) => {
  if (!req.user || !req.user.companyRegNum) {
    return res.status(403).json({ error: 'Only authenticated company administrators can add extra telecallers.' });
  }

  try {
    // Check current plan type of company
    const compCheck = await db.queryMain('SELECT plan_type FROM companies WHERE reg_num = $1', [req.user.companyRegNum]);
    if (compCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Company not found.' });
    }
    const company = compCheck.rows[0];
    const plan = company.plan_type || 'monthly';

    // Charge: Monthly is ₹59. Annual is ₹49 * 12 = ₹588
    const totalAmount = plan === 'annual' ? 49 * 12 : 59;
    const amountInPaise = totalAmount * 100;

    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (!keyId || !keySecret) {
      return res.status(500).json({ error: 'Razorpay API credentials are not configured on the server.' });
    }

    const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    
    console.log(`[Razorpay] Creating extra telecaller order: INR ${totalAmount} for company ${req.user.companyRegNum}`);

    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authHeader
      },
      body: JSON.stringify({
        amount: amountInPaise,
        currency: 'INR',
        receipt: `extra_${req.user.companyRegNum}_${Date.now()}`
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[Razorpay] Extra telecaller order creation failed:', errorText);
      throw new Error(`Razorpay API responded with status ${response.status}: ${errorText}`);
    }

    const orderData = await response.json();
    res.json({
      orderId: orderData.id,
      amount: orderData.amount,
      keyId: keyId,
      rate: totalAmount
    });

  } catch (error) {
    console.error('Create Razorpay extra telecaller order error:', error);
    res.status(500).json({ error: 'Server error creating extra telecaller payment order: ' + error.message });
  }
};

// Verify payment and add 1 extra telecaller, incrementing company's seat limit (Admin only)
exports.addExtraTelecallerWithPayment = async (req, res) => {
  if (!req.user || !req.user.companyRegNum) {
    return res.status(403).json({ error: 'Only authenticated company administrators can add extra telecallers.' });
  }

  const { 
    name, email, password,
    razorpay_order_id, razorpay_payment_id, razorpay_signature 
  } = req.body;

  if (!name || !email) {
    return res.status(400).json({ error: 'Please provide name and email/mobile number.' });
  }

  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return res.status(400).json({ error: 'Payment details are missing.' });
  }

  try {
    // 1. Verify Razorpay Signature
    const crypto = require('crypto');
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    
    if (!keySecret) {
      return res.status(500).json({ error: 'Razorpay credentials not configured.' });
    }

    const signatureText = razorpay_order_id + '|' + razorpay_payment_id;
    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(signatureText)
      .digest('hex');

    if (expectedSignature !== razorpay_signature) {
      console.warn('[Razorpay] Extra telecaller signature verification failed!');
      return res.status(400).json({ error: 'Payment verification signature mismatch. Telecaller not registered.' });
    }

    // 2. Register User in tenant database
    const userExists = await db.query('SELECT * FROM users WHERE email = $1', [email]);
    if (userExists.rows.length > 0) {
      return res.status(400).json({ error: 'User already exists with this email/mobile number.' });
    }

    const finalPassword = password || 'telecaller_nopassword';
    const salaryCheck = parseOptionalSalary(req.body.salary);
    if (!salaryCheck.valid) {
      return res.status(400).json({ error: salaryCheck.error });
    }
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(finalPassword, salt);

    const registeredUser = await db.query(
      'INSERT INTO users (name, email, password_hash, plain_password, role, salary) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name, email, salary',
      [name, email, passwordHash, finalPassword, 'telecaller', salaryCheck.value]
    );

    // 3. Increment the company's seat limit (no_of_telecallers) in master DB
    await db.queryMain(
      'UPDATE companies SET no_of_telecallers = COALESCE(no_of_telecallers, 0) + 1 WHERE reg_num = $1',
      [req.user.companyRegNum]
    );

    res.status(201).json({
      success: true,
      message: 'Payment verified and extra telecaller registered successfully. Limit increased by 1 seat.',
      user: registeredUser.rows[0]
    });

  } catch (error) {
    console.error('Add extra telecaller error:', error);
    res.status(500).json({ error: 'Server error during extra telecaller registration: ' + error.message });
  }
};

// Toggle Call Recording for a company (superadmin can toggle any company, company admin toggles own company)
exports.toggleCallRecording = async (req, res) => {
  try {
    const { regNum, enabled } = req.body;

    // Company admin can only toggle their own company
    let targetRegNum = req.user.companyRegNum || regNum;

    if (!targetRegNum) {
      return res.status(400).json({ error: 'Company registration number is required.' });
    }

    // Verify company exists
    const compCheck = await db.queryMain('SELECT reg_num, call_recording_enabled, call_recording_end_date, plan_type FROM companies WHERE reg_num = $1', [targetRegNum]);
    if (compCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Company not found.' });
    }
    const company = compCheck.rows[0];
    const planType = company.plan_type || 'monthly';

    if (planType === 'basic') {
      return res.status(403).json({ error: 'Call recording is not available on the Basic Plan. Please upgrade to the Starter or Growth plan.' });
    }

    // If company admin is trying to toggle ON, verify their subscription is active (Growth plan is free)
    if (req.user.companyRegNum && enabled && planType !== 'growth') {
      const endDate = company.call_recording_end_date;
      if (!endDate) {
        return res.status(403).json({ error: 'You must pay to activate the Call Recording subscription.' });
      }
      
      const now = new Date();
      const expiry = db.parseSafeDate(endDate);
      if (expiry && expiry < now) {
        return res.status(403).json({ error: 'Your Call Recording subscription has expired. Please visit the Billing page to renew.' });
      }
    }

    const newValue = enabled ? 1 : 0;
    await db.queryMain(
      'UPDATE companies SET call_recording_enabled = $1 WHERE reg_num = $2',
      [newValue, targetRegNum]
    );

    res.json({
      success: true,
      callRecordingEnabled: enabled,
      message: enabled
        ? 'Call recording has been enabled for this company.'
        : 'Call recording has been disabled for this company.'
    });
  } catch (error) {
    console.error('Toggle call recording error:', error);
    res.status(500).json({ error: 'Server error toggling call recording.' });
  }
};

// Create Razorpay Order specifically for Call Recording Add-on (Admin only)
exports.createCallRecordingOrder = async (req, res) => {
  if (!req.user || !req.user.companyRegNum) {
    return res.status(403).json({ error: 'Only authenticated company administrators can purchase call recording.' });
  }

  try {
    // Check current plan type of company
    const compCheck = await db.queryMain('SELECT plan_type FROM companies WHERE reg_num = $1', [req.user.companyRegNum]);
    if (compCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Company not found.' });
    }
    const company = compCheck.rows[0];
    const plan = company.plan_type || 'monthly';

    if (plan === 'basic') {
      return res.status(403).json({ error: 'Call recording is not available on the Basic Plan. Please upgrade to the Starter or Growth plan.' });
    }

    if (plan === 'growth') {
      return res.status(400).json({ error: 'Call recording is already free and enabled on the Growth Plan.' });
    }

    // Charge: Starter or legacy monthly plan call recording add-on is ₹3999/annually.
    let totalAmount = 3999;
    const amountInPaise = totalAmount * 100;

    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (!keyId || !keySecret) {
      return res.status(500).json({ error: 'Razorpay API credentials are not configured.' });
    }

    const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    
    console.log(`[Razorpay] Creating call recording add-on order for ${req.user.companyRegNum}: INR ${totalAmount} (${amountInPaise} paise)`);
    
    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authHeader
      },
      body: JSON.stringify({
        amount: amountInPaise,
        currency: 'INR',
        receipt: `rec_rec_${Date.now()}`
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Razorpay responded with status ${response.status}: ${errorText}`);
    }

    const orderData = await response.json();
    res.json({
      orderId: orderData.id,
      amount: orderData.amount,
      keyId: keyId,
      plan,
      totalAmount
    });
  } catch (error) {
    console.error('Create call recording order error:', error);
    res.status(500).json({ error: 'Server error creating payment order: ' + error.message });
  }
};

// Verify payment and enable call recording (Admin only)
exports.enableCallRecordingWithPayment = async (req, res) => {
  if (!req.user || !req.user.companyRegNum) {
    return res.status(403).json({ error: 'Only authenticated company administrators can verify call recording payments.' });
  }

  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return res.status(400).json({ error: 'Payment verification details are missing.' });
  }

  try {
    // 1. Verify Signature
    const crypto = require('crypto');
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    
    if (!keySecret) {
      return res.status(500).json({ error: 'Razorpay credentials not configured.' });
    }

    const signatureText = razorpay_order_id + '|' + razorpay_payment_id;
    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(signatureText)
      .digest('hex');

    if (expectedSignature !== razorpay_signature) {
      console.warn('[Razorpay] Signature mismatch for call recording payment!');
      return res.status(400).json({ error: 'Payment verification signature mismatch.' });
    }

    // 2. Fetch company plan type to calculate expiry date
    const compCheck = await db.queryMain('SELECT plan_type, call_recording_end_date FROM companies WHERE reg_num = $1', [req.user.companyRegNum]);
    if (compCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Company not found.' });
    }
    const company = compCheck.rows[0];
    const plan = company.plan_type || 'monthly';

    // Extend recording date starting from now or from the previous end date if still active
    const now = new Date();
    let startDate = now;
    if (company.call_recording_end_date) {
      const currentExpiry = db.parseSafeDate(company.call_recording_end_date);
      if (currentExpiry && currentExpiry > now) {
        startDate = currentExpiry;
      }
    }

    let endDate = new Date(startDate);
    if (plan === 'starter' || plan === 'growth' || plan === 'annual') {
      endDate.setFullYear(endDate.getFullYear() + 1);
    } else {
      endDate.setMonth(endDate.getMonth() + 1);
    }
    const callRecordingEndDate = endDate.toISOString();

    // 3. Update DB
    await db.queryMain(
      'UPDATE companies SET call_recording_enabled = 1, call_recording_end_date = $1 WHERE reg_num = $2',
      [callRecordingEndDate, req.user.companyRegNum]
    );

    res.json({
      success: true,
      callRecordingEnabled: true,
      callRecordingEndDate,
      message: 'Call recording payment verified and activated successfully!'
    });
  } catch (error) {
    console.error('Verify call recording payment error:', error);
    res.status(500).json({ error: 'Server error during call recording activation: ' + error.message });
  }
};

exports.forgotPassword = async (req, res) => {
  const { email } = req.body;

  if (!email) {
    return res.status(400).json({ error: 'Please provide email address.' });
  }

  try {
    // 1. Check if email is superadmin or company admin
    const superadminCheck = await db.queryMain('SELECT * FROM users WHERE email = $1', [email]);
    const companyCheck = await db.queryMain('SELECT * FROM companies WHERE admin_email = $1', [email]);

    if (superadminCheck.rows.length === 0 && companyCheck.rows.length === 0) {
      return res.status(400).json({ error: 'No admin or partner account found with this email address.' });
    }

    // 2. Generate 6-digit verification code
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

    // 3. Clear existing requests and save
    await db.queryMain('DELETE FROM password_resets WHERE email = $1', [email]);
    await db.queryMain(
      'INSERT INTO password_resets (email, otp, expires_at, created_at) VALUES ($1, $2, $3, CURRENT_TIMESTAMP)',
      [email, otp, expiresAt.toISOString()]
    );

    // 4. Send email
    const fromEmail = process.env.FROM_EMAIL || 'eazziogroup@gmail.com';
    const mailOptions = {
      from: `"Eazzio Support" <${fromEmail}>`,
      to: email,
      subject: 'Eazzio Password Reset Code',
      html: `
        <div style="font-family: Arial, sans-serif; padding: 20px; color: #333; max-width: 500px; margin: auto; border: 1px solid #e2e8f0; border-radius: 12px; box-shadow: 0 4px 6px rgba(0,0,0,0.05);">
          <h2 style="color: #6366F1; text-align: center;">Eazzio Password Reset</h2>
          <p>You requested to reset your password. Use the following verification code to complete the request:</p>
          <div style="font-size: 24px; font-weight: bold; background-color: #F3F4F6; padding: 15px; margin: 20px 0; text-align: center; border-radius: 8px; letter-spacing: 6px; color: #4F46E5;">
            ${otp}
          </div>
          <p>This verification code is valid for 15 minutes. If you did not make this request, please ignore this email.</p>
          <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
          <p style="font-size: 12px; color: #64748b; text-align: center;">Regards,<br/>Team Eazzio Technologies Pvt Ltd</p>
        </div>
      `
    };

    await mailTransporter.sendMail(mailOptions);
    res.json({ success: true, message: 'Verification OTP sent to your registered email.' });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ error: 'Server error while sending reset OTP: ' + error.message });
  }
};

exports.resetPassword = async (req, res) => {
  const { email, otp, newPassword } = req.body;

  if (!email || !otp || !newPassword) {
    return res.status(400).json({ error: 'Please provide email, verification code, and new password.' });
  }

  try {
    // 1. Verify OTP
    const resetRes = await db.queryMain('SELECT * FROM password_resets WHERE email = $1 AND otp = $2 ORDER BY id DESC LIMIT 1', [email, otp]);
    if (resetRes.rows.length === 0) {
      return res.status(400).json({ error: 'Invalid or incorrect verification code.' });
    }

    const resetRecord = resetRes.rows[0];
    const expiresAt = new Date(resetRecord.expires_at);
    if (expiresAt < new Date()) {
      return res.status(400).json({ error: 'The verification code has expired. Please request a new one.' });
    }

    // 2. Hash and update password
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(newPassword, salt);

    if (email === 'tellecaller111@eazzio.com') {
      const superRes = await db.queryMain('UPDATE users SET password_hash = $1, plain_password = $2 WHERE email = $3 RETURNING id', [passwordHash, newPassword, email]);
      if (superRes.rows.length > 0) {
        await revokeUserRefreshTokens({ userId: superRes.rows[0].id, companyRegNum: null, role: 'admin' });
      }
    } else {
      // Company Admin
      // Update master database companies table
      await db.queryMain('UPDATE companies SET admin_password_hash = $1, admin_plain_password = $2 WHERE admin_email = $3', [passwordHash, newPassword, email]);
      
      // Update tenant database users table (where role = admin)
      const compCheck = await db.queryMain('SELECT reg_num FROM companies WHERE admin_email = $1', [email]);
      if (compCheck.rows.length > 0) {
        const regNum = compCheck.rows[0].reg_num;
        await db.dbStorage.run({ companyRegNum: regNum }, async () => {
          await db.query("UPDATE users SET password_hash = $1, plain_password = $2 WHERE role = 'admin'", [passwordHash, newPassword]);
        });
        await revokeUserRefreshTokens({ userId: 1, companyRegNum: regNum, role: 'admin' });
      }
    }

    // 3. Clear reset token
    await db.queryMain('DELETE FROM password_resets WHERE email = $1', [email]);

    res.json({ success: true, message: 'Password reset successfully. You can now login with your new password.' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ error: 'Server error while resetting password: ' + error.message });
  }
};

// Update current user's profile details (Name & Profile Photo)
exports.updateProfile = async (req, res) => {
  const userId = req.user.id;
  const regNum = req.user.companyRegNum;
  const { name } = req.body;

  if (!name) {
    return res.status(400).json({ error: 'Name is required' });
  }

  try {
    let profilePhotoUrl = null;
    if (req.file) {
      profilePhotoUrl = `/uploads/profiles/${req.file.filename}`;
    }

    if (regNum) {
      // Company isolated user (Telecaller or Admin)
      await db.dbStorage.run({ companyRegNum: regNum }, async () => {
        if (profilePhotoUrl) {
          await db.query(
            'UPDATE users SET name = $1, profile_photo = $2 WHERE id = $3',
            [name, profilePhotoUrl, userId]
          );
        } else {
          await db.query(
            'UPDATE users SET name = $1 WHERE id = $2',
            [name, userId]
          );
        }
      });
    } else {
      // Main DB user (Superadmin or Admin without companyRegNum)
      if (profilePhotoUrl) {
        await db.queryMain(
          'UPDATE users SET name = $1, profile_photo = $2 WHERE id = $3',
          [name, profilePhotoUrl, userId]
        );
      } else {
        await db.queryMain(
          'UPDATE users SET name = $1 WHERE id = $2',
          [name, userId]
        );
      }
    }

    res.json({
      success: true,
      message: 'Profile updated successfully.',
      user: {
        name,
        profilePhoto: profilePhotoUrl
      }
    });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({ error: 'Server error updating profile.' });
  }
};

// Get other telecallers in the same company (colleagues)
exports.getColleagues = async (req, res) => {
  const regNum = req.user.companyRegNum;
  const userId = req.user.id;

  if (!regNum) {
    return res.json([]);
  }

  try {
    let result;
    await db.dbStorage.run({ companyRegNum: regNum }, async () => {
      // Fetch other users who are telecallers in the same company
      result = await db.query(
        "SELECT id, name, email, role, status, profile_photo FROM users WHERE role = 'telecaller' AND id != $1",
        [userId]
      );
    });

    res.json(result.rows);
  } catch (error) {
    console.error('Get colleagues error:', error);
    res.status(500).json({ error: 'Server error fetching colleagues.' });
  }
};

// Change Password — telecaller changes their own password
exports.changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const userId = req.user.id;
    const companyRegNum = req.user.companyRegNum;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current password and new password are required.' });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters.' });
    }

    // Fetch the current user record
    let userResult;
    await db.dbStorage.run({ companyRegNum }, async () => {
      userResult = await db.query('SELECT id, password_hash, plain_password FROM users WHERE id = $1', [userId]);
    });

    if (!userResult || userResult.rows.length === 0) {
      return res.status(404).json({ error: 'User not found.' });
    }

    const user = userResult.rows[0];

    // Verify current password
    const isMatch = await bcrypt.compare(currentPassword, user.password_hash);
    if (!isMatch) {
      return res.status(400).json({ error: 'Current password is incorrect.' });
    }

    // Hash new password
    const newHash = await bcrypt.hash(newPassword, 10);

    // Update password in DB
    await db.dbStorage.run({ companyRegNum }, async () => {
      await db.query(
        'UPDATE users SET password_hash = $1, plain_password = $2 WHERE id = $3',
        [newHash, newPassword, userId]
      );
    });

    await revokeUserRefreshTokens({ userId, companyRegNum: companyRegNum || null, role: req.user.role });

    res.json({ message: 'Password changed successfully.' });
  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({ error: 'Server error changing password.' });
  }
};

exports.getCompanySettings = async (req, res) => {
  const regNum = req.user.companyRegNum;
  if (!regNum) {
    return res.status(403).json({ error: 'Access forbidden. Not associated with a company.' });
  }

  try {
    const compRes = await db.queryMain(
      `SELECT work_time_limit_hours, talk_time_limit_hours, proxy_limit_minutes,
              timezone, shift_start_time, shift_end_time, allowed_work_apps,
              target_calling_efficiency, target_talk_time_utilisation, target_conversion,
              default_grid_size, default_grid_sort
       FROM companies WHERE reg_num = $1`,
      [regNum]
    );
    if (compRes.rows.length === 0) {
      return res.status(404).json({ error: 'Company not found.' });
    }
    const company = compRes.rows[0];
    let allowedWorkApps = ['com.google.android.dialer', 'com.android.dialer', 'com.samsung.android.dialer', 'com.whatsapp.w4b'];
    try {
      if (company.allowed_work_apps) {
        allowedWorkApps = JSON.parse(company.allowed_work_apps);
      }
    } catch (_) {}

    res.json({
      workTimeLimitHours: company.work_time_limit_hours ?? 8,
      talkTimeLimitHours: company.talk_time_limit_hours ?? 4,
      proxyLimitMinutes: company.proxy_limit_minutes ?? 10,
      timezone: company.timezone || 'Asia/Kolkata',
      shiftStartTime: company.shift_start_time || '09:30',
      shiftEndTime: company.shift_end_time || '18:30',
      allowedWorkApps,
      targetCallingEfficiency: company.target_calling_efficiency ?? 50,
      targetTalkTimeUtilisation: company.target_talk_time_utilisation ?? 40,
      targetConversion: company.target_conversion ?? 15,
      defaultGridSize: company.default_grid_size ?? 2,
      defaultGridSort: company.default_grid_sort || 'name'
    });
  } catch (error) {
    console.error('Get company settings error:', error);
    res.status(500).json({ error: 'Server error retrieving company settings.' });
  }
};

exports.updateCompanySettings = async (req, res) => {
  const regNum = req.user.companyRegNum;
  const {
    workTimeLimitHours,
    talkTimeLimitHours,
    proxyLimitMinutes,
    timezone,
    shiftStartTime,
    shiftEndTime,
    allowedWorkApps,
    targetCallingEfficiency,
    targetTalkTimeUtilisation,
    targetConversion,
    defaultGridSize,
    defaultGridSort
  } = req.body;

  if (!regNum) {
    return res.status(403).json({ error: 'Access forbidden. Not associated with a company.' });
  }

  try {
    const appsJson = Array.isArray(allowedWorkApps)
      ? JSON.stringify(allowedWorkApps.map((s) => String(s).trim()).filter(Boolean))
      : undefined;

    const validGridSize = [1, 2, 3, 4].includes(Number(defaultGridSize)) ? Number(defaultGridSize) : null;
    const validGridSort = ['name', 'status', 'talk_time', 'calls'].includes(defaultGridSort) ? defaultGridSort : null;

    await db.queryMain(
      `UPDATE companies 
       SET work_time_limit_hours = $1,
           talk_time_limit_hours = $2,
           proxy_limit_minutes = $3,
           timezone = COALESCE($4, timezone),
           shift_start_time = COALESCE($5, shift_start_time),
           shift_end_time = COALESCE($6, shift_end_time),
           allowed_work_apps = COALESCE($7, allowed_work_apps),
           target_calling_efficiency = COALESCE($8, target_calling_efficiency),
           target_talk_time_utilisation = COALESCE($9, target_talk_time_utilisation),
           target_conversion = COALESCE($10, target_conversion),
           default_grid_size = COALESCE($11, default_grid_size),
           default_grid_sort = COALESCE($12, default_grid_sort)
       WHERE reg_num = $13`,
      [
        parseInt(workTimeLimitHours ?? 8, 10),
        parseInt(talkTimeLimitHours ?? 4, 10),
        parseInt(proxyLimitMinutes ?? 10, 10),
        timezone || null,
        shiftStartTime || null,
        shiftEndTime || null,
        appsJson || null,
        targetCallingEfficiency !== undefined ? parseInt(targetCallingEfficiency, 10) : null,
        targetTalkTimeUtilisation !== undefined ? parseInt(targetTalkTimeUtilisation, 10) : null,
        targetConversion !== undefined ? parseInt(targetConversion, 10) : null,
        validGridSize,
        validGridSort,
        regNum
      ]
    );
    res.json({ success: true, message: 'Company settings updated successfully.' });
  } catch (error) {
    console.error('Update company settings error:', error);
    res.status(500).json({ error: 'Server error updating company settings.' });
  }
};

exports.getAdminMonitorSettings = async (req, res) => {
  const adminId = req.user.id;
  const companyRegNum = req.user.companyRegNum || '';

  try {
    const result = await db.queryMain(
      `SELECT grid_size, sort_by
       FROM admin_monitor_settings
       WHERE admin_id = $1 AND company_reg_num = $2`,
      [adminId, companyRegNum]
    );
    const settings = result.rows[0];
    return res.json({
      defaultGridSize: settings?.grid_size ?? 2,
      defaultGridSort: 'status'
    });
  } catch (error) {
    console.error('Get admin monitor settings error:', error);
    return res.status(500).json({ error: 'Server error retrieving monitor settings.' });
  }
};

exports.updateAdminMonitorSettings = async (req, res) => {
  const adminId = req.user.id;
  const companyRegNum = req.user.companyRegNum || '';
  const gridSize = Number(req.body.defaultGridSize);
  const sortBy = req.body.defaultGridSort;

  if (![1, 2, 3, 4].includes(gridSize)) {
    return res.status(400).json({ error: 'Default grid size must be between 1 and 4.' });
  }
  if (!['name', 'status', 'talk_time', 'calls'].includes(sortBy)) {
    return res.status(400).json({ error: 'Invalid default monitor sort.' });
  }

  try {
    await db.queryMain(
      `INSERT INTO admin_monitor_settings (admin_id, company_reg_num, grid_size, sort_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (admin_id, company_reg_num)
       DO UPDATE SET grid_size = EXCLUDED.grid_size,
                     sort_by = EXCLUDED.sort_by,
                     updated_at = CURRENT_TIMESTAMP`,
      [adminId, companyRegNum, gridSize, 'status']
    );
    return res.json({ success: true, defaultGridSize: gridSize, defaultGridSort: 'status' });
  } catch (error) {
    console.error('Update admin monitor settings error:', error);
    return res.status(500).json({ error: 'Server error saving monitor settings.' });
  }
};

exports.incrementWhatsappCount = async (req, res) => {
  const userId = req.user.id;
  const regNum = req.user.companyRegNum;

  if (!regNum) {
    return res.status(403).json({ error: 'Access forbidden. Not associated with a company.' });
  }

  try {
    const todayStr = getTrackingDate(); // YYYY-MM-DD
    const sessionCheck = await db.query(
      'SELECT id FROM telecaller_sessions WHERE telecaller_id = $1 AND date = $2',
      [userId, todayStr]
    );

    if (sessionCheck.rows.length === 0) {
      await db.query(
        'INSERT INTO telecaller_sessions (telecaller_id, date, whatsapp_messages_count) VALUES ($1, $2, 1)',
        [userId, todayStr]
      );
    } else {
      await db.query(
        'UPDATE telecaller_sessions SET whatsapp_messages_count = whatsapp_messages_count + 1 WHERE telecaller_id = $1 AND date = $2',
        [userId, todayStr]
      );
    }

    res.json({ success: true, message: 'WhatsApp message count incremented.' });
  } catch (error) {
    console.error('Increment WhatsApp count error:', error);
    res.status(500).json({ error: 'Server error incrementing WhatsApp count.' });
  }
};

// Rotate refresh token and issue a fresh short-lived access token
exports.refreshToken = async (req, res) => {
  const cookies = parseCookies(req);
  const cookieToken = cookies[REFRESH_COOKIE_NAME];
  const rawToken = (req.body && req.body.refreshToken) || cookieToken;
  const usedCookie = Boolean(!req.body?.refreshToken && cookieToken);
  const isWebClient = req.body?.clientType === 'web' || usedCookie;

  if (!rawToken) {
    return res.status(401).json({ error: 'missing_refresh_token', message: 'Refresh token is required.' });
  }

  try {
    const tokenHash = hashToken(rawToken);
    const tokenRes = await db.queryMain('SELECT * FROM refresh_tokens WHERE token_hash = $1', [tokenHash]);
    if (tokenRes.rows.length === 0) {
      if (usedCookie) clearRefreshCookie(res, req);
      return res.status(401).json({
        code: 'REFRESH_TOKEN_INVALID',
        error: 'invalid_refresh_token',
        message: 'Invalid refresh token.'
      });
    }

    const record = tokenRes.rows[0];
    let replaySession = null;

    if (record.revoked_at) {
      const revokedAt = db.parseSafeDate(record.revoked_at);
      const secondsSinceRevoke = revokedAt ? (Date.now() - revokedAt.getTime()) / 1000 : Infinity;
      if (
        record.replaced_by_id &&
        record.replacement_session_encrypted &&
        secondsSinceRevoke <= REFRESH_REPLAY_GRACE_SECONDS
      ) {
        try {
          replaySession = await getRecoverableRefreshSession(record);
        } catch (recoveryError) {
          console.error('Unable to recover rotated refresh session:', recoveryError);
          return res.status(500).json({ error: 'Unable to recover refresh session. Please retry.' });
        }
      }

      if (!replaySession) {
        if (await isTelecallerAccountDisabled(record)) {
          return res.status(401).json({
            code: 'ACCOUNT_DISABLED',
            error: 'account_disabled',
            message: 'Your account was deactivated by admin.'
          });
        }
        if (usedCookie) clearRefreshCookie(res, req);
        return res.status(401).json({
          code: 'REFRESH_TOKEN_REVOKED',
          error: 'refresh_token_revoked',
          message: 'Session has been revoked.'
        });
      }
    }

    const expiresAt = db.parseSafeDate(record.expires_at);
    if (!replaySession && (!expiresAt || expiresAt < new Date())) {
      if (await isTelecallerAccountDisabled(record)) {
        return res.status(401).json({
          code: 'ACCOUNT_DISABLED',
          error: 'account_disabled',
          message: 'Your account was deactivated by admin.'
        });
      }
      if (usedCookie) clearRefreshCookie(res, req);
      return res.status(401).json({
        code: 'REFRESH_TOKEN_EXPIRED',
        error: 'refresh_token_expired',
        message: 'Refresh token expired.'
      });
    }

    let userPayload = null;

    if (record.company_reg_num) {
      const compRes = await db.queryMain('SELECT * FROM companies WHERE reg_num = $1', [record.company_reg_num]);
      if (compRes.rows.length === 0) {
        return res.status(401).json({
          code: 'ACCOUNT_DISABLED',
          error: 'account_disabled',
          message: 'Your account was deactivated by admin.'
        });
      }
      const company = compRes.rows[0];

      // Ensure tenant schema is available
      await db.ensureCompanySchema(
        company.reg_num,
        company.name,
        company.admin_email,
        company.admin_password_hash,
        company.admin_plain_password
      );

      if (company.subscription_end) {
        const expiry = db.parseSafeDate(company.subscription_end);
        if (expiry && expiry < new Date()) {
          return res.status(403).json({
            error: 'subscription_expired',
            message: 'Your company subscription has expired.'
          });
        }
      }

      if (record.role === 'telecaller') {
        let userRow = null;
        await db.dbStorage.run({ companyRegNum: company.reg_num }, async () => {
          const uRes = await db.query('SELECT id, name, email, role, status, is_active FROM users WHERE id = $1', [record.user_id]);
          if (uRes.rows.length > 0) userRow = uRes.rows[0];
        });

        if (!userRow || userRow.is_active === false) {
          await db.queryMain('UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE id = $1', [record.id]);
          return res.status(401).json({
            code: 'ACCOUNT_DISABLED',
            error: 'account_disabled',
            message: 'Your account was deactivated by admin.'
          });
        }

        userPayload = {
          id: userRow.id,
          name: userRow.name,
          email: userRow.email,
          role: userRow.role,
          companyRegNum: company.reg_num,
          deviceId: record.device_id || null
        };
      } else {
        // Company admin
        userPayload = {
          id: 1,
          name: company.name + ' Admin',
          email: company.admin_email,
          role: 'admin',
          companyRegNum: company.reg_num
        };
      }
    } else {
      // Superadmin
      const uRes = await db.queryMain('SELECT id, name, email, role FROM users WHERE id = $1', [record.user_id]);
      if (uRes.rows.length === 0) {
        return res.status(401).json({
          code: 'ACCOUNT_DISABLED',
          error: 'account_disabled',
          message: 'Your account was deactivated by admin.'
        });
      }
      const u = uRes.rows[0];
      userPayload = {
        id: u.id,
        name: u.name,
        email: u.email,
        role: 'admin',
        companyRegNum: null
      };
    }

    let newAccessToken;
    let newRefreshToken;
    if (replaySession) {
      newAccessToken = replaySession.accessToken;
      newRefreshToken = replaySession.refreshToken;
    } else {
      newAccessToken = signAccessToken(userPayload);
      const { id: newTokenId, rawToken: candidateRefreshToken } = await createRefreshTokenRecord({
        userId: record.user_id,
        companyRegNum: record.company_reg_num,
        role: record.role,
        deviceId: record.device_id
      });
      const encryptedSession = encryptRefreshSession(
        JSON.stringify({
          accessToken: newAccessToken,
          refreshToken: candidateRefreshToken
        }),
        REFRESH_SECRET
      );
      const rotationResult = await db.queryMain(
        `UPDATE refresh_tokens
         SET revoked_at = CURRENT_TIMESTAMP,
             replaced_by_id = $1,
             replacement_session_encrypted = $2
         WHERE id = $3 AND revoked_at IS NULL
         RETURNING id`,
        [newTokenId, encryptedSession, record.id]
      );

      if (rotationResult.rowCount !== 1) {
        await db.queryMain(
          'UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE id = $1 AND revoked_at IS NULL',
          [newTokenId]
        );
        const latestRecord = await db.queryMain(
          'SELECT * FROM refresh_tokens WHERE id = $1',
          [record.id]
        );
        try {
          replaySession = latestRecord.rows[0]
            ? await getRecoverableRefreshSession(latestRecord.rows[0])
            : null;
        } catch (recoveryError) {
          console.error('Unable to recover concurrently rotated refresh session:', recoveryError);
          return res.status(500).json({ error: 'Unable to recover refresh session. Please retry.' });
        }
        if (!replaySession) {
          return res.status(409).json({
            error: 'refresh_race',
            message: 'Refresh token was rotated concurrently; please retry.'
          });
        }
        newAccessToken = replaySession.accessToken;
        newRefreshToken = replaySession.refreshToken;
      } else {
        newRefreshToken = candidateRefreshToken;
      }
    }

    if (record.role === 'telecaller' && record.company_reg_num) {
      await db.dbStorage.run({ companyRegNum: record.company_reg_num }, async () => {
        await db.query('UPDATE users SET current_token = $1, last_active_at = CURRENT_TIMESTAMP WHERE id = $2', [newAccessToken, record.user_id]);
        if (record.device_id) {
          await db.query('UPDATE devices SET last_sync_at = CURRENT_TIMESTAMP WHERE id = $1', [record.device_id]);
        }
      });
    }

    if (isWebClient) {
      setRefreshCookie(res, req, newRefreshToken);
    }

    return res.json({
      token: newAccessToken,
      refreshToken: newRefreshToken,
      expiresIn: ACCESS_TOKEN_SECONDS,
      user: userPayload
    });
  } catch (error) {
    console.error('Refresh token error:', error);
    return res.status(500).json({ error: 'Server error refreshing token.' });
  }
};

// Logout: revoke refresh token, clear cookie, and mark telecaller offline
exports.logout = async (req, res) => {
  try {
    const cookies = parseCookies(req);
    const rawToken = (req.body && req.body.refreshToken) || cookies[REFRESH_COOKIE_NAME];

    if (rawToken) {
      const tokenHash = hashToken(rawToken);
      const tokenRes = await db.queryMain('SELECT user_id, company_reg_num, role FROM refresh_tokens WHERE token_hash = $1', [tokenHash]);
      await db.queryMain('UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE token_hash = $1 AND revoked_at IS NULL', [tokenHash]);

      if (tokenRes.rows.length > 0 && tokenRes.rows[0].role === 'telecaller' && tokenRes.rows[0].company_reg_num) {
        const { user_id, company_reg_num } = tokenRes.rows[0];
        await db.dbStorage.run({ companyRegNum: company_reg_num }, async () => {
          await db.query(
            `UPDATE users
             SET status_changed_at = CASE WHEN status <> 'offline' THEN CURRENT_TIMESTAMP ELSE status_changed_at END,
                 status = 'offline', current_token = NULL
             WHERE id = $1`,
            [user_id]
          );
        });
      }
    } else if (req.user && req.user.role === 'telecaller' && req.user.companyRegNum) {
      await db.query(
        `UPDATE users
         SET status_changed_at = CASE WHEN status <> 'offline' THEN CURRENT_TIMESTAMP ELSE status_changed_at END,
             status = 'offline', current_token = NULL
         WHERE id = $1`,
        [req.user.id]
      );
      await revokeUserRefreshTokens({ userId: req.user.id, companyRegNum: req.user.companyRegNum, role: 'telecaller' });
    }

    clearRefreshCookie(res, req);
    return res.json({ success: true, message: 'Logged out successfully.' });
  } catch (error) {
    console.error('Logout error:', error);
    return res.status(500).json({ error: 'Server error during logout.' });
  }
};

// Admin: revoke a telecaller's device or all sessions for a telecaller
exports.revokeDevice = async (req, res) => {
  const { deviceId, userId } = req.body;
  const companyRegNum = req.user.companyRegNum;

  if (!deviceId && !userId) {
    return res.status(400).json({ error: 'deviceId or userId is required.' });
  }

  try {
    let targetUserId = userId ? parseInt(userId, 10) : null;

    if (deviceId) {
      const devRes = await db.query(
        'UPDATE devices SET revoked_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING user_id',
        [deviceId]
      );
      if (devRes.rows.length > 0) {
        targetUserId = devRes.rows[0].user_id;
      }
      await db.queryMain(
        'UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE device_id = $1 AND company_reg_num = $2 AND revoked_at IS NULL',
        [deviceId, companyRegNum]
      );
    }

    if (targetUserId) {
      await db.query(
        `UPDATE users
         SET status_changed_at = CASE WHEN status <> 'offline' THEN CURRENT_TIMESTAMP ELSE status_changed_at END,
             current_token = NULL, status = 'offline'
         WHERE id = $1`,
        [targetUserId]
      );
      if (!deviceId) {
        await db.query('UPDATE devices SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = $1', [targetUserId]);
        await revokeUserRefreshTokens({ userId: targetUserId, companyRegNum, role: 'telecaller' });
      }
    }

    return res.json({ success: true, message: 'Device/session revoked successfully.' });
  } catch (error) {
    console.error('Revoke device error:', error);
    return res.status(500).json({ error: 'Server error revoking device.' });
  }
};
