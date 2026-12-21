import express from 'express';
import crypto from 'crypto';
import {
  createMailTransport,
  isMailConfigured,
  readMailConfig,
  sendMail
} from './mailer.js';
import { db, isDbConfigured } from './db.js';
import { startNotificationScheduler } from './notifications.js';

const app = express();
const PORT = Number(process.env.PORT || 3100);
const JWT_SECRET = process.env.JWT_SECRET || '';
const MAX_RECIPIENTS = 50;
const MAX_SUBJECT_LENGTH = 200;
const MAX_BODY_LENGTH = 500 * 1024;
const RESET_REQUEST_WINDOW_MS = 15 * 60 * 1000;
const RESET_REQUEST_LIMIT = 5;
const resetRequestLog = new Map();

const mailConfig = readMailConfig();
const mailConfigured = isMailConfigured(mailConfig);
const transporter = mailConfigured ? createMailTransport(mailConfig) : null;

class ValidationError extends Error {}

app.disable('x-powered-by');
// mail_service is only reachable behind nginx, which sets X-Forwarded-For.
app.set('trust proxy', 1);
app.use(express.json({ limit: process.env.MAIL_BODY_LIMIT || '2mb' }));

function base64UrlDecode(input) {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

function base64UrlEncode(buffer) {
  return Buffer.from(buffer)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function verifyJwt(token) {
  if (!JWT_SECRET) throw new Error('JWT_SECRET is not configured');
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('Invalid token');
  const [headerPart, payloadPart, signaturePart] = parts;
  const header = JSON.parse(base64UrlDecode(headerPart).toString('utf8'));
  if (header.alg !== 'HS256') throw new Error('Unsupported token algorithm');

  const data = `${headerPart}.${payloadPart}`;
  const expected = base64UrlEncode(crypto.createHmac('sha256', JWT_SECRET).update(data).digest());
  const actual = Buffer.from(signaturePart);
  const expectedBuf = Buffer.from(expected);
  if (actual.length !== expectedBuf.length || !crypto.timingSafeEqual(actual, expectedBuf)) {
    throw new Error('Invalid token signature');
  }

  const payload = JSON.parse(base64UrlDecode(payloadPart).toString('utf8'));
  if (payload.exp && Number(payload.exp) * 1000 < Date.now()) {
    throw new Error('Token expired');
  }
  return payload;
}

function getBearerToken(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : null;
}

function requireAuth(req, res, next) {
  try {
    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Missing authorization token' });
    const claims = verifyJwt(token);
    const role = claims.role_name || claims.role;
    if (!role || !['admin', 'psychologist'].includes(role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    req.user = {
      id: claims.user_id || claims.sub || null,
      role,
      email: claims.email || null,
      name: claims.name || null
    };
    next();
  } catch (err) {
    return res.status(401).json({ error: err.message || 'Invalid token' });
  }
}

function normalizeRecipients(value, field) {
  if (value === undefined || value === null) return undefined;

  const values = Array.isArray(value) ? value : [value];
  if (values.length === 0) throw new ValidationError(`${field} must contain at least one address`);
  if (values.length > MAX_RECIPIENTS) {
    throw new ValidationError(`${field} may contain at most ${MAX_RECIPIENTS} addresses`);
  }

  return values.map((item) => {
    const raw = String(item || '').trim();
    if (!raw || raw.length > 320 || /[\r\n]/.test(raw)) {
      throw new ValidationError(`Invalid address in ${field}`);
    }

    const match = raw.match(/<([^<>]+)>\s*$/);
    const address = (match ? match[1] : raw).trim();
    if (!/^[^\s@<>]+@[^\s@<>]+$/.test(address)) {
      throw new ValidationError(`Invalid address in ${field}: ${raw}`);
    }
    return raw;
  });
}

function normalizeText(value, field, maxLength) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ValidationError(`${field} must be a string`);
  if (value.length > maxLength) {
    throw new ValidationError(`${field} is too long (max ${maxLength} characters)`);
  }
  return value;
}

function buildMessage(body) {
  const to = normalizeRecipients(body.to, 'to');
  if (!to || to.length === 0) throw new ValidationError('to is required');

  const subject = String(body.subject || '').trim();
  if (!subject) throw new ValidationError('subject is required');
  if (subject.length > MAX_SUBJECT_LENGTH || /[\r\n]/.test(subject)) {
    throw new ValidationError(`subject must be a single line (max ${MAX_SUBJECT_LENGTH} characters)`);
  }

  const text = normalizeText(body.text, 'text', MAX_BODY_LENGTH);
  const html = normalizeText(body.html, 'html', MAX_BODY_LENGTH);
  if (!text && !html) throw new ValidationError('text or html is required');

  return {
    to,
    cc: normalizeRecipients(body.cc, 'cc'),
    bcc: normalizeRecipients(body.bcc, 'bcc'),
    replyTo: normalizeRecipients(body.replyTo, 'replyTo'),
    subject,
    text,
    html
  };
}

function readPositiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value || ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function textToHtml(text) {
  return `<div style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.6;">${escapeHtml(text).replace(/\n/g, '<br>')}</div>`;
}

function getBaseUrl(req) {
  const configured = String(process.env.APP_BASE_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;

  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const proto = forwardedProto || req.protocol || 'http';
  const host = forwardedHost || req.get('host');
  return `${proto}://${host}`.replace(/\/+$/, '');
}

function isRateLimited(key) {
  const now = Date.now();
  const cutoff = now - RESET_REQUEST_WINDOW_MS;
  for (const [entryKey, timestamps] of resetRequestLog.entries()) {
    const active = timestamps.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      resetRequestLog.delete(entryKey);
    } else if (entryKey === key) {
      resetRequestLog.set(entryKey, active);
    }
  }

  const timestamps = resetRequestLog.get(key) || [];
  if (timestamps.length >= RESET_REQUEST_LIMIT) return true;
  timestamps.push(now);
  resetRequestLog.set(key, timestamps);
  return false;
}

async function sendSystemMail(message) {
  if (!mailConfigured || !transporter) {
    throw new Error('Mail service is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASSWORD.');
  }
  const built = buildMessage(message);
  return sendMail(built, { transporter, config: mailConfig });
}

app.get('/health', async (req, res) => {
  const health = { ok: true, configured: mailConfigured };

  if (req.query.verify === '1' && transporter) {
    try {
      await transporter.verify();
      health.smtp = 'ok';
    } catch (err) {
      health.ok = false;
      health.smtp = 'error';
      health.error = err.message;
      return res.status(503).json(health);
    }
  }

  res.json(health);
});

app.post('/send', requireAuth, async (req, res) => {
  if (!mailConfigured || !transporter) {
    return res.status(503).json({
      error: 'Mail service is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASSWORD.'
    });
  }

  try {
    const message = buildMessage(req.body || {});
    const result = await sendMail(message, { transporter, config: mailConfig });
    return res.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(400).json({ error: err.message });
    }
    console.error('Mail send failed:', err.message);
    return res.status(502).json({ error: 'Failed to send email', detail: err.message });
  }
});

app.post('/password-reset/request', async (req, res) => {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  if (!email || email.length > 320 || /[\r\n]/.test(email) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Valid email is required' });
  }

  if (!mailConfigured || !transporter) {
    return res.status(503).json({
      error: 'Mail service is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASSWORD.'
    });
  }

  if (!isDbConfigured || !db) {
    return res.status(503).json({ error: 'Database is not configured for mail service' });
  }

  const rateKey = `${req.ip || 'unknown'}:${email}`;
  if (isRateLimited(rateKey)) {
    return res.status(429).json({ error: 'Too many password reset requests. Please try again later.' });
  }

  try {
    const userResult = await db.query(
      `SELECT id, name, email
       FROM public.users
       WHERE lower(email) = $1 AND is_active = true
       LIMIT 1`,
      [email]
    );

    const genericResponse = {
      ok: true,
      message: 'If the email address belongs to an account, a password reset link has been sent.'
    };

    if (userResult.rows.length === 0) {
      return res.json(genericResponse);
    }

    const user = userResult.rows[0];
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const ttlMinutes = readPositiveInteger(process.env.PASSWORD_RESET_TTL_MINUTES, 60);
    const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);

    await db.query('DELETE FROM public.password_reset_tokens WHERE expires_at <= NOW()');
    await db.query('DELETE FROM public.password_reset_tokens WHERE user_id = $1 AND used_at IS NULL', [user.id]);
    await db.query(
      `INSERT INTO public.password_reset_tokens (user_id, token_hash, expires_at)
       VALUES ($1, $2, $3)`,
      [user.id, tokenHash, expiresAt]
    );

    const resetLink = `${getBaseUrl(req)}/admin/reset-password.html?token=${encodeURIComponent(token)}`;
    const displayName = user.name || user.email;
    const text = [
      `Merhaba ${displayName},`,
      '',
      'MMPI Test Sistemi hesabınız için şifre sıfırlama talebi aldık.',
      '',
      `Şifrenizi belirlemek için aşağıdaki bağlantıyı kullanın:`,
      resetLink,
      '',
      `Bu bağlantı ${ttlMinutes} dakika geçerlidir ve yalnızca bir kez kullanılabilir.`,
      'Bu talebi siz yapmadıysanız bu e-postayı dikkate almayın.',
      '',
      'MMPI Test Yönetim Sistemi'
    ].join('\n');

    const message = buildMessage({
      to: [user.email],
      subject: 'MMPI Test Sistemi - Şifre Sıfırlama',
      text,
      html: textToHtml(text)
    });

    try {
      await sendMail(message, { transporter, config: mailConfig });
    } catch (mailErr) {
      await db.query('DELETE FROM public.password_reset_tokens WHERE token_hash = $1', [tokenHash]).catch(() => {});
      console.error('Password reset email failed:', mailErr.message);
      return res.status(502).json({ error: 'Failed to send email', detail: mailErr.message });
    }

    return res.json(genericResponse);
  } catch (err) {
    console.error('Password reset request failed:', err.message);
    return res.status(500).json({ error: 'Password reset request failed' });
  }
});

app.use((err, req, res, next) => {
  if (!err) return next();
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body too large' });
  }
  console.error('Mail service error:', err.message);
  return res.status(500).json({ error: 'Internal server error' });
});

const scheduler = startNotificationScheduler({
  db,
  sendMailFn: sendSystemMail,
  logger: console.log
});

const server = app.listen(PORT, () => {
  console.log(`Mail service listening on port ${PORT}`);
  if (!mailConfigured) {
    console.warn('SMTP is not configured; /send will return 503 until .env is updated.');
  }
  if (!JWT_SECRET) {
    console.warn('JWT_SECRET is not configured; authenticated requests will fail.');
  }
  if (!isDbConfigured) {
    console.warn('PGRST_DB_URI is not configured; password reset and notification jobs are disabled.');
  }
});

function shutdown() {
  if (scheduler) scheduler.stop();
  if (db) {
    db.end().catch(() => {});
  }
  if (transporter) transporter.close();
  server.close(() => process.exit(0));
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
