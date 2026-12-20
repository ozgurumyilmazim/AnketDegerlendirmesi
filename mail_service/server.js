import express from 'express';
import crypto from 'crypto';
import {
  createMailTransport,
  isMailConfigured,
  readMailConfig,
  sendMail
} from './mailer.js';

const app = express();
const PORT = Number(process.env.PORT || 3100);
const JWT_SECRET = process.env.JWT_SECRET || '';
const MAX_RECIPIENTS = 50;
const MAX_SUBJECT_LENGTH = 200;
const MAX_BODY_LENGTH = 500 * 1024;

const mailConfig = readMailConfig();
const mailConfigured = isMailConfigured(mailConfig);
const transporter = mailConfigured ? createMailTransport(mailConfig) : null;

class ValidationError extends Error {}

app.disable('x-powered-by');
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

const server = app.listen(PORT, () => {
  console.log(`Mail service listening on port ${PORT}`);
  if (!mailConfigured) {
    console.warn('SMTP is not configured; /send will return 503 until .env is updated.');
  }
  if (!JWT_SECRET) {
    console.warn('JWT_SECRET is not configured; authenticated requests will fail.');
  }
});

function shutdown() {
  if (transporter) transporter.close();
  server.close(() => process.exit(0));
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
