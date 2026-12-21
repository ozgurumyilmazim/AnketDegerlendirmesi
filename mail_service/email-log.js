const DEFAULT_TEMPLATE_KEY = 'custom';
const DEFAULT_TEMPLATE_NAME = 'Özel E-posta';
const DEFAULT_PURPOSE_KEY = 'manual_email';
const DEFAULT_PURPOSE_LABEL = 'Manuel E-posta';

export const SYSTEM_SENDER = {
  id: null,
  name: 'Zamanlayıcı',
  email: null,
  role: 'system'
};

export const ANONYMOUS_SENDER = {
  id: null,
  name: 'Anonim Kullanıcı',
  email: null,
  role: 'anonymous'
};

function cleanText(value, maxLength, fallback) {
  if (value === undefined || value === null) return fallback;
  const normalized = String(value).replace(/[\r\n]+/g, ' ').trim();
  if (!normalized) return fallback;
  return normalized.slice(0, maxLength);
}

function cleanKey(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const normalized = String(value).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
  return normalized ? normalized.slice(0, 100) : fallback;
}

export function normalizeMailMeta(source = {}) {
  const raw = source && typeof source === 'object' ? source : {};
  return {
    templateKey: cleanKey(raw.templateKey ?? raw.template_key, DEFAULT_TEMPLATE_KEY),
    templateName: cleanText(raw.templateName ?? raw.template_name, 200, DEFAULT_TEMPLATE_NAME),
    purposeKey: cleanKey(raw.purposeKey ?? raw.purpose_key, DEFAULT_PURPOSE_KEY),
    purposeLabel: cleanText(raw.purposeLabel ?? raw.purpose_label, 200, DEFAULT_PURPOSE_LABEL)
  };
}

export function getSenderFromRequest(req) {
  const user = (req && req.user) || {};
  return {
    id: user.id || null,
    name: user.name || user.email || 'Bilinmeyen Kullanıcı',
    email: user.email || null,
    role: user.role || 'unknown'
  };
}

function normalizeAddressList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item || '').trim())
    .filter(Boolean);
}

function normalizeSenderId(value) {
  if (!value) return null;
  const id = String(value).trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
    ? id
    : null;
}

export async function logEmailAttempt({
  db,
  status,
  message,
  result,
  error,
  config,
  sender,
  meta,
  originalEmailId = null,
  isResend = false
}) {
  if (!db) return null;

  const normalizedMeta = normalizeMailMeta(meta);
  const normalizedSender = sender || {};
  const accepted = result && Array.isArray(result.accepted) ? result.accepted : [];
  const rejected = result && Array.isArray(result.rejected) ? result.rejected : [];
  const serverResponse = status === 'sent'
    ? String((result && result.response) || '')
    : String((error && error.message) || error || '');

  const queryResult = await db.query(
    `INSERT INTO public.email_logs (
       template_key, template_name, purpose_key, purpose_label, status,
       to_addresses, cc_addresses, bcc_addresses, reply_to_addresses,
       subject, text_body, html_body,
       sender_user_id, sender_name, sender_email, sender_role,
       smtp_host, smtp_port, smtp_user, smtp_from,
       server_response, message_id, accepted, rejected,
       is_resend, original_email_id
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb,
       $10, $11, $12,
       $13, $14, $15, $16,
       $17, $18, $19, $20,
       $21, $22, $23::jsonb, $24::jsonb,
       $25, $26
     )
     RETURNING id`,
    [
      normalizedMeta.templateKey,
      normalizedMeta.templateName,
      normalizedMeta.purposeKey,
      normalizedMeta.purposeLabel,
      status === 'failed' ? 'failed' : 'sent',
      JSON.stringify(normalizeAddressList(message && message.to)),
      JSON.stringify(normalizeAddressList(message && message.cc)),
      JSON.stringify(normalizeAddressList(message && message.bcc)),
      JSON.stringify(normalizeAddressList(message && message.replyTo)),
      String((message && message.subject) || ''),
      message && message.text !== undefined && message.text !== null ? String(message.text) : null,
      message && message.html !== undefined && message.html !== null ? String(message.html) : null,
      normalizeSenderId(normalizedSender.id),
      normalizedSender.name ? String(normalizedSender.name).slice(0, 200) : null,
      normalizedSender.email ? String(normalizedSender.email).slice(0, 320) : null,
      normalizedSender.role ? String(normalizedSender.role).slice(0, 50) : null,
      config && config.host ? String(config.host).slice(0, 255) : null,
      config && Number.isFinite(Number(config.port)) ? Number(config.port) : null,
      config && config.user ? String(config.user).slice(0, 320) : null,
      config && config.from ? String(config.from).slice(0, 320) : null,
      serverResponse,
      result && result.messageId ? String(result.messageId) : null,
      JSON.stringify(accepted.map((item) => String(item))),
      JSON.stringify(rejected.map((item) => String(item))),
      Boolean(isResend),
      originalEmailId || null
    ]
  );

  return queryResult.rows[0] ? queryResult.rows[0].id : null;
}

export async function logEmailAttemptSafe(params) {
  if (!params || !params.db) return null;
  try {
    return await logEmailAttempt(params);
  } catch (err) {
    console.error('Failed to save email log:', err && err.message ? err.message : err);
    return null;
  }
}
