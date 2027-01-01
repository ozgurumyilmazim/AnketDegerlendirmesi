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
import {
  ANONYMOUS_SENDER,
  SYSTEM_SENDER,
  getSenderFromRequest,
  logEmailAttemptSafe,
  normalizeMailMeta
} from './email-log.js';

const app = express();
const PORT = Number(process.env.PORT || 3100);
const JWT_SECRET = process.env.JWT_SECRET || '';
const MAX_RECIPIENTS = 50;
const MAX_SUBJECT_LENGTH = 200;
const MAX_BODY_LENGTH = 500 * 1024;
const RESET_REQUEST_WINDOW_MS = 15 * 60 * 1000;
const RESET_REQUEST_LIMIT = 5;
const resetRequestLog = new Map();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PASSWORD_RESET_META = {
  templateKey: 'password_reset',
  templateName: 'Şifre Sıfırlama',
  purposeKey: 'password_reset',
  purposeLabel: 'Şifre Sıfırlama Talebi'
};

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
  if (!payload.exp || Number(payload.exp) * 1000 < Date.now()) {
    throw new Error('Token expired');
  }
  return payload;
}

function getBearerToken(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : null;
}

async function requireAuth(req, res, next) {
  try {
    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ error: 'Missing authorization token' });
    const claims = verifyJwt(token);
    const role = claims.role_name;
    if (!role || !['admin', 'psychologist'].includes(role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    const userId = String(claims.user_id || '');
    if (!/^[0-9a-f-]{36}$/i.test(userId)) {
      return res.status(401).json({ error: 'Invalid token' });
    }
    if (!isDbConfigured || !db) {
      return res.status(503).json({ error: 'Database is not configured for mail service' });
    }
    const userResult = await db.query(
      'SELECT id, role, is_active, token_version FROM public.users WHERE id = $1',
      [userId]
    );
    const user = userResult.rows[0];
    if (!user || user.is_active !== true ||
        String(user.token_version) !== String(claims.token_version) ||
        user.role !== role) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    req.user = {
      id: claims.user_id,
      role,
      email: claims.email || null,
      name: claims.name || null
    };
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin permission required' });
  }
  next();
}

function requireDb(req, res, next) {
  if (!isDbConfigured || !db) {
    return res.status(503).json({ error: 'Database is not configured for mail service' });
  }
  next();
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

async function deliverMail(message, options = {}) {
  if (!mailConfigured || !transporter) {
    throw new Error('Mail service is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASSWORD.');
  }

  const meta = normalizeMailMeta(options.meta);
  const baseLog = {
    db,
    message,
    config: mailConfig,
    sender: options.sender,
    meta,
    originalEmailId: options.originalEmailId || null,
    isResend: Boolean(options.isResend)
  };

  try {
    const result = await sendMail(message, { transporter, config: mailConfig });
    const logId = await logEmailAttemptSafe({ ...baseLog, status: 'sent', result });
    return { result, logId };
  } catch (err) {
    await logEmailAttemptSafe({ ...baseLog, status: 'failed', error: err });
    throw err;
  }
}

async function sendSystemMail(message, meta) {
  const built = buildMessage(message);
  const { result } = await deliverMail(built, { meta, sender: SYSTEM_SENDER });
  return result;
}

function parseDateBoundary(value) {
  if (!value) return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return { error: true };
  return { iso: date.toISOString() };
}

function parseLogFilters(query = {}) {
  const filters = {
    limit: Math.min(Math.max(Number.parseInt(query.limit, 10) || 50, 1), 200),
    offset: Math.max(Number.parseInt(query.offset, 10) || 0, 0),
    q: String(query.q || '').trim().slice(0, 200),
    purpose: String(query.purpose || '').trim().slice(0, 100),
    template: String(query.template || '').trim().slice(0, 100),
    status: String(query.status || '').trim(),
    from: null,
    to: null
  };

  if (!['', 'sent', 'failed'].includes(filters.status)) {
    throw new ValidationError('Invalid status filter');
  }

  const from = parseDateBoundary(query.from);
  if (from && from.error) throw new ValidationError('Invalid from filter');
  filters.from = from ? from.iso : null;

  const to = parseDateBoundary(query.to);
  if (to && to.error) throw new ValidationError('Invalid to filter');
  filters.to = to ? to.iso : null;

  return filters;
}

function escapeLike(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function buildEmailLogWhere(filters) {
  const clauses = [];
  const params = [];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (filters.from) clauses.push(`created >= ${add(filters.from)}::timestamptz`);
  if (filters.to) clauses.push(`created <= ${add(filters.to)}::timestamptz`);
  if (filters.purpose) clauses.push(`purpose_key = ${add(filters.purpose)}`);
  if (filters.template) clauses.push(`template_key = ${add(filters.template)}`);
  if (filters.status) clauses.push(`status = ${add(filters.status)}`);

  if (filters.q) {
    const placeholder = add(`%${escapeLike(filters.q)}%`);
    clauses.push(`(
      to_addresses::text ILIKE ${placeholder}
      OR cc_addresses::text ILIKE ${placeholder}
      OR bcc_addresses::text ILIKE ${placeholder}
      OR subject ILIKE ${placeholder}
      OR COALESCE(text_body, '') ILIKE ${placeholder}
      OR COALESCE(html_body, '') ILIKE ${placeholder}
      OR COALESCE(sender_name, '') ILIKE ${placeholder}
      OR COALESCE(sender_email, '') ILIKE ${placeholder}
      OR COALESCE(purpose_label, '') ILIKE ${placeholder}
      OR COALESCE(template_name, '') ILIKE ${placeholder}
      OR COALESCE(smtp_host, '') ILIKE ${placeholder}
      OR COALESCE(smtp_user, '') ILIKE ${placeholder}
      OR COALESCE(server_response, '') ILIKE ${placeholder}
    )`);
  }

  return {
    whereSql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params
  };
}

app.get('/health', async (req, res) => {
  const health = {
    ok: true,
    configured: mailConfigured,
    logging: Boolean(isDbConfigured && db)
  };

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

app.post('/send', requireAuth, requireAdmin, async (req, res) => {
  if (!mailConfigured || !transporter) {
    return res.status(503).json({
      error: 'Mail service is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASSWORD.'
    });
  }

  try {
    const body = req.body || {};
    const message = buildMessage(body);
    const { result, logId } = await deliverMail(message, {
      meta: normalizeMailMeta(body),
      sender: getSenderFromRequest(req)
    });
    return res.json({ ok: true, ...result, logId });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(400).json({ error: err.message });
    }
    console.error('Mail send failed:', err.message);
    // 503 (not 502): Cloudflare replaces origin 502 responses with its own
    // generic error page, which hides the real SMTP error from the UI.
    return res.status(503).json({ error: 'Failed to send email', detail: err.message });
  }
});

app.get('/email-logs/options', requireAuth, requireAdmin, requireDb, async (req, res) => {
  try {
    const [purposesResult, templatesResult] = await Promise.all([
      db.query(
        `SELECT DISTINCT purpose_key, purpose_label
         FROM public.email_logs
         ORDER BY purpose_label`
      ),
      db.query(
        `SELECT DISTINCT template_key, template_name
         FROM public.email_logs
         ORDER BY template_name`
      )
    ]);

    return res.json({
      purposes: purposesResult.rows.map((row) => ({
        key: row.purpose_key,
        label: row.purpose_label
      })),
      templates: templatesResult.rows.map((row) => ({
        key: row.template_key,
        label: row.template_name
      }))
    });
  } catch (err) {
    console.error('Failed to load email log options:', err.message);
    return res.status(500).json({ error: 'Failed to load email log options' });
  }
});

app.get('/email-logs', requireAuth, requireAdmin, requireDb, async (req, res) => {
  try {
    const filters = parseLogFilters(req.query || {});
    const { whereSql, params } = buildEmailLogWhere(filters);

    const countResult = await db.query(
      `SELECT COUNT(*)::int AS total FROM public.email_logs ${whereSql}`,
      params
    );
    const total = countResult.rows[0] ? countResult.rows[0].total : 0;

    const limitPlaceholder = `$${params.length + 1}`;
    const offsetPlaceholder = `$${params.length + 2}`;
    const rowsResult = await db.query(
      `SELECT id, created, template_key, template_name, purpose_key, purpose_label, status,
              to_addresses, cc_addresses, bcc_addresses, reply_to_addresses, subject,
              LEFT(COALESCE(NULLIF(text_body, ''), html_body, ''), 400) AS text_preview,
              (html_body IS NOT NULL AND html_body <> '') AS has_html,
              sender_user_id, sender_name, sender_email, sender_role,
              smtp_host, smtp_port, smtp_user, smtp_from,
              server_response, message_id, accepted, rejected,
              is_resend, original_email_id
       FROM public.email_logs
       ${whereSql}
       ORDER BY created DESC, id DESC
       LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
      [...params, filters.limit, filters.offset]
    );

    return res.json({
      logs: rowsResult.rows,
      total,
      limit: filters.limit,
      offset: filters.offset
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(400).json({ error: err.message });
    }
    console.error('Failed to load email logs:', err.message);
    return res.status(500).json({ error: 'Failed to load email logs' });
  }
});

app.get('/email-logs/:id', requireAuth, requireAdmin, requireDb, async (req, res) => {
  const id = String(req.params.id || '').trim();
  if (!UUID_PATTERN.test(id)) {
    return res.status(400).json({ error: 'Invalid email log id' });
  }

  try {
    const result = await db.query('SELECT * FROM public.email_logs WHERE id = $1', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Email log not found' });
    }
    return res.json({ log: result.rows[0] });
  } catch (err) {
    console.error('Failed to load email log:', err.message);
    return res.status(500).json({ error: 'Failed to load email log' });
  }
});

app.post('/email-logs/:id/resend', requireAuth, requireAdmin, requireDb, async (req, res) => {
  if (!mailConfigured || !transporter) {
    return res.status(503).json({
      error: 'Mail service is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASSWORD.'
    });
  }

  const id = String(req.params.id || '').trim();
  if (!UUID_PATTERN.test(id)) {
    return res.status(400).json({ error: 'Invalid email log id' });
  }

  try {
    const result = await db.query('SELECT * FROM public.email_logs WHERE id = $1', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Email log not found' });
    }

    const row = result.rows[0];
    const nonEmptyList = (value) => (Array.isArray(value) && value.length > 0 ? value : undefined);

    let message;
    try {
      message = buildMessage({
        to: nonEmptyList(row.to_addresses),
        cc: nonEmptyList(row.cc_addresses),
        bcc: nonEmptyList(row.bcc_addresses),
        replyTo: nonEmptyList(row.reply_to_addresses),
        subject: row.subject,
        text: row.text_body || undefined,
        html: row.html_body || undefined
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return res.status(400).json({ error: `Stored email cannot be resent: ${err.message}` });
      }
      throw err;
    }

    try {
      const { result: mailResult, logId } = await deliverMail(message, {
        meta: {
          templateKey: row.template_key,
          templateName: row.template_name,
          purposeKey: row.purpose_key,
          purposeLabel: row.purpose_label
        },
        sender: getSenderFromRequest(req),
        originalEmailId: row.id,
        isResend: true
      });
      return res.json({ ok: true, logId, ...mailResult });
    } catch (mailErr) {
      console.error('Mail resend failed:', mailErr.message);
      return res.status(503).json({ error: 'Failed to resend email', detail: mailErr.message });
    }
  } catch (err) {
    console.error('Failed to resend email log:', err.message);
    return res.status(500).json({ error: 'Failed to resend email' });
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
      await deliverMail(message, {
        meta: PASSWORD_RESET_META,
        sender: ANONYMOUS_SENDER
      });
    } catch (mailErr) {
      await db.query('DELETE FROM public.password_reset_tokens WHERE token_hash = $1', [tokenHash]).catch(() => {});
      console.error('Password reset email failed:', mailErr.message);
      return res.status(503).json({ error: 'Failed to send email', detail: mailErr.message });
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
