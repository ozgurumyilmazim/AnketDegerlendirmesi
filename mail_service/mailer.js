import nodemailer from 'nodemailer';

const DEFAULT_SMTP_PORT = 587;

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function readPositiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value || ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function readMailConfig(env = process.env) {
  const host = String(env.SMTP_HOST || '').trim();
  const port = readPositiveInteger(env.SMTP_PORT, DEFAULT_SMTP_PORT);
  const user = String(env.SMTP_USER || '').trim();
  const password = String(env.SMTP_PASSWORD || env.SMTP_KEY || env.SMTP_PASS || '');
  const from = String(env.SMTP_FROM || user).trim();
  const secure = parseBoolean(env.SMTP_SECURE, port === 465);

  return { host, port, user, password, from, secure };
}

export function isMailConfigured(config = readMailConfig()) {
  return Boolean(config.host && config.port && config.user && config.password && config.from);
}

export function createMailTransport(config = readMailConfig()) {
  if (!isMailConfigured(config)) {
    const error = new Error(
      'SMTP is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASSWORD in .env.'
    );
    error.code = 'MAIL_NOT_CONFIGURED';
    throw error;
  }

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.user,
      pass: config.password
    },
    pool: true,
    maxConnections: readPositiveInteger(process.env.SMTP_MAX_CONNECTIONS, 3),
    maxMessages: readPositiveInteger(process.env.SMTP_MAX_MESSAGES, 100),
    connectionTimeout: readPositiveInteger(process.env.SMTP_CONNECTION_TIMEOUT_MS, 15000),
    greetingTimeout: readPositiveInteger(process.env.SMTP_GREETING_TIMEOUT_MS, 15000),
    socketTimeout: readPositiveInteger(process.env.SMTP_SOCKET_TIMEOUT_MS, 30000)
  });

  // Pooled transports emit "error" for connection failures. Without a
  // listener Node treats it as an uncaught exception and the process exits.
  transporter.on('error', (err) => {
    console.error('SMTP transport error:', err && err.message ? err.message : err);
  });

  return transporter;
}

export async function sendMail(message, options = {}) {
  const config = options.config || readMailConfig(options.env);
  const transporter = options.transporter || createMailTransport(config);

  const info = await transporter.sendMail({
    from: message.from || config.from,
    to: message.to,
    cc: message.cc,
    bcc: message.bcc,
    replyTo: message.replyTo,
    subject: message.subject,
    text: message.text,
    html: message.html
  });

  return {
    messageId: info.messageId,
    accepted: info.accepted || [],
    rejected: info.rejected || [],
    response: info.response || ''
  };
}

export async function verifyMailConnection(config = readMailConfig()) {
  const transporter = createMailTransport(config);
  try {
    return await transporter.verify();
  } finally {
    transporter.close();
  }
}
