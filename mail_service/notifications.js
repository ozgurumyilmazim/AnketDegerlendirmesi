const DEFAULT_INTERVAL_MS = 60000;
const DEFAULT_TIMEZONE = 'Europe/Istanbul';
const DEFAULT_DAILY_REPORT_TIME = '08:00';

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function parseRecipients(value) {
  if (!value) return [];
  return String(value)
    .split(/[,;\n]+/)
    .map((item) => item.trim())
    .filter((item) => item && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item))
    .slice(0, 50);
}

function normalizeTime(value) {
  const match = String(value || '').trim().match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  return match ? match[0] : DEFAULT_DAILY_REPORT_TIME;
}

function getLocalParts(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((part) => [part.type, part.value])
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`
  };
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

function formatDateTR(value, timeZone = DEFAULT_TIMEZONE) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('tr-TR', {
    timeZone,
    dateStyle: 'short',
    timeStyle: 'short'
  });
}

async function loadSettings(db) {
  const result = await db.query(
    `SELECT setting_key, setting_value
     FROM public.settings
     WHERE setting_key IN (
       'email_notifications', 'notification_email',
       'daily_report', 'daily_report_time', 'contact_info'
     )`
  );
  return Object.fromEntries(result.rows.map((row) => [row.setting_key, row.setting_value]));
}

async function getState(db, key) {
  const result = await db.query(
    'SELECT state_value FROM public.email_job_state WHERE state_key = $1',
    [key]
  );
  return result.rows[0]?.state_value || null;
}

async function setState(db, key, value) {
  await db.query(
    `INSERT INTO public.email_job_state (state_key, state_value, updated)
     VALUES ($1, $2, NOW())
     ON CONFLICT (state_key)
     DO UPDATE SET state_value = EXCLUDED.state_value, updated = NOW()`,
    [key, value]
  );
}

async function sendCompletedTestNotification(db, settings, timeZone, sendMailFn, logger) {
  const enabled = parseBoolean(settings.email_notifications, true);
  const recipients = parseRecipients(settings.notification_email);

  if (!enabled || recipients.length === 0) {
    await setState(db, 'last_completed_test_at', new Date().toISOString());
    return;
  }

  let lastCompletedAt = await getState(db, 'last_completed_test_at');
  if (!lastCompletedAt) {
    lastCompletedAt = new Date().toISOString();
    await setState(db, 'last_completed_test_at', lastCompletedAt);
    return;
  }

  const result = await db.query(
    `SELECT tr.id,
            COALESCE(tr.end_time, tr.updated, tr.created) AS completed_at,
            p.first_name, p.last_name, p.tc_no
     FROM public.test_results tr
     LEFT JOIN public.participants p ON p.id = tr.participant_id
     WHERE tr.status = 'completed'
       AND COALESCE(tr.end_time, tr.updated, tr.created) > $1
     ORDER BY completed_at ASC
     LIMIT 50`,
    [lastCompletedAt]
  );

  if (result.rows.length === 0) return;

  const rows = result.rows;
  const maxCompletedAt = rows[rows.length - 1].completed_at;
  const lines = rows.map((row) => {
    const name = [row.first_name, row.last_name].filter(Boolean).join(' ').trim() || 'Bilinmeyen katılımcı';
    const tc = row.tc_no ? ` (TC: ${row.tc_no})` : '';
    return `- ${name}${tc} - ${formatDateTR(row.completed_at, timeZone)}`;
  });
  const text = [
    `MMPI test sisteminde ${rows.length} yeni test tamamlandı.`,
    '',
    ...lines,
    '',
    'Panelden test sonuçlarını görüntüleyebilirsiniz.'
  ].join('\n');
  const subject = `MMPI - ${rows.length} yeni test tamamlandı`;

  await sendMailFn({
    to: recipients,
    subject,
    text,
    html: textToHtml(text)
  }, {
    templateKey: 'test_completed_notification',
    templateName: 'Test Tamamlama Bildirimi',
    purposeKey: 'test_completed_notification',
    purposeLabel: 'Test Tamamlama Bildirimi'
  });

  const nextState = new Date(maxCompletedAt).toISOString();
  await setState(db, 'last_completed_test_at', nextState);
  logger(`Sent completion notification for ${rows.length} test(s)`);
}

async function sendDailyReport(db, settings, timeZone, sendMailFn, logger) {
  const enabled = parseBoolean(settings.daily_report, false);
  const recipients = parseRecipients(settings.notification_email);
  const now = new Date();
  const localNow = getLocalParts(now, timeZone);
  const reportTime = normalizeTime(settings.daily_report_time);

  if (!enabled || recipients.length === 0) {
    await setState(db, 'daily_report_last_sent', localNow.date);
    return;
  }

  if (localNow.time < reportTime) return;

  const lastSent = await getState(db, 'daily_report_last_sent');
  if (lastSent === localNow.date) return;

  const statsResult = await db.query(
    `WITH bounds AS (
       SELECT (date_trunc('day', NOW() AT TIME ZONE $1::text) AT TIME ZONE $1::text) AS start_ts,
              ((date_trunc('day', NOW() AT TIME ZONE $1::text) + interval '1 day') AT TIME ZONE $1::text) AS end_ts
     )
     SELECT
       (SELECT COUNT(*)::int FROM public.participants, bounds
         WHERE created >= start_ts AND created < end_ts) AS new_participants,
       (SELECT COUNT(*)::int FROM public.test_results, bounds
         WHERE created >= start_ts AND created < end_ts) AS started_tests,
       (SELECT COUNT(*)::int FROM public.test_results, bounds
         WHERE status = 'completed'
           AND COALESCE(end_time, updated, created) >= start_ts
           AND COALESCE(end_time, updated, created) < end_ts) AS completed_tests,
       (SELECT COUNT(*)::int FROM public.reports, bounds
         WHERE created >= start_ts AND created < end_ts) AS reports_created`,
    [timeZone]
  );
  const stats = statsResult.rows[0] || {
    new_participants: 0,
    started_tests: 0,
    completed_tests: 0,
    reports_created: 0
  };

  const completedResult = await db.query(
    `WITH bounds AS (
       SELECT (date_trunc('day', NOW() AT TIME ZONE $1::text) AT TIME ZONE $1::text) AS start_ts,
              ((date_trunc('day', NOW() AT TIME ZONE $1::text) + interval '1 day') AT TIME ZONE $1::text) AS end_ts
     )
     SELECT COALESCE(tr.end_time, tr.updated, tr.created) AS completed_at,
            p.first_name, p.last_name, p.tc_no
     FROM public.test_results tr
     LEFT JOIN public.participants p ON p.id = tr.participant_id
     CROSS JOIN bounds
     WHERE tr.status = 'completed'
       AND COALESCE(tr.end_time, tr.updated, tr.created) >= bounds.start_ts
       AND COALESCE(tr.end_time, tr.updated, tr.created) < bounds.end_ts
     ORDER BY completed_at ASC
     LIMIT 100`,
    [timeZone]
  );

  const completedLines = completedResult.rows.map((row) => {
    const name = [row.first_name, row.last_name].filter(Boolean).join(' ').trim() || 'Bilinmeyen katılımcı';
    const tc = row.tc_no ? ` (TC: ${row.tc_no})` : '';
    return `- ${name}${tc} - ${formatDateTR(row.completed_at, timeZone)}`;
  });

  const [year, month, day] = localNow.date.split('-');
  const displayDate = `${day}.${month}.${year}`;
  const text = [
    `MMPI Günlük Raporu - ${displayDate}`,
    '',
    `Yeni katılımcı: ${stats.new_participants}`,
    `Başlatılan test: ${stats.started_tests}`,
    `Tamamlanan test: ${stats.completed_tests}`,
    `Oluşturulan rapor: ${stats.reports_created}`,
    '',
    'Bugün tamamlanan testler:',
    ...(completedLines.length > 0 ? completedLines : ['- Kayıt yok'])
  ].join('\n');

  await sendMailFn({
    to: recipients,
    subject: `MMPI Günlük Raporu - ${displayDate}`,
    text,
    html: textToHtml(text)
  }, {
    templateKey: 'daily_report',
    templateName: 'Günlük Rapor',
    purposeKey: 'daily_report',
    purposeLabel: 'Günlük Rapor Bildirimi'
  });

  await setState(db, 'daily_report_last_sent', localNow.date);
  logger(`Sent daily report for ${localNow.date}`);
}

export function startNotificationScheduler({ db, sendMailFn, logger = console.log }) {
  if (!db) return { stop() {} };

  const timeZone = String(process.env.APP_TIMEZONE || DEFAULT_TIMEZONE).trim() || DEFAULT_TIMEZONE;
  const intervalMs = Math.max(
    Number.parseInt(process.env.EMAIL_JOB_INTERVAL_MS || String(DEFAULT_INTERVAL_MS), 10) || DEFAULT_INTERVAL_MS,
    5000
  );
  let running = false;
  let timer = null;
  let stopped = false;

  async function runOnce() {
    if (running || stopped) return;
    running = true;
    try {
      const settings = await loadSettings(db);
      await sendCompletedTestNotification(db, settings, timeZone, sendMailFn, logger);
      await sendDailyReport(db, settings, timeZone, sendMailFn, logger);
    } catch (err) {
      logger('Email notification job failed: ' + (err && err.message ? err.message : err));
    } finally {
      running = false;
    }
  }

  timer = setInterval(runOnce, intervalMs);
  const initialTimer = setTimeout(runOnce, 3000);

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
      clearTimeout(initialTimer);
    }
  };
}
