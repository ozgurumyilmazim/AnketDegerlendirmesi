# Mail Service

Small Express service that sends transactional email through SMTP using Nodemailer.

## Responsibilities

- Send email with `POST /send`.
- Authenticate requests with the same JWT produced by `api.login()`.
- Handle anonymous password reset requests with `POST /password-reset/request`.
- Run the scheduled completed-test notification and daily report jobs against
  the settings saved from the admin notifications page.
- Store every email attempt (successful or failed) in `public.email_logs` with
  the template/purpose metadata, full message, sender user, SMTP server and
  server response.
- Expose admin-only email log listing, filtering, detail and resend endpoints.
- Read SMTP and database settings from environment variables (`.env`).
- Keep SMTP credentials on the server; never expose them to the browser.

## Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/health` | No | Returns `{ ok, configured, logging }`. Add `?verify=1` to test the SMTP connection. |
| `POST` | `/send` | Bearer JWT (`admin` or `psychologist`) | Sends an email. |
| `POST` | `/password-reset/request` | No | Sends a password reset link when the address belongs to an active user. |
| `GET` | `/email-logs` | Bearer JWT (`admin` only) | Lists email logs with filters (`from`, `to`, `purpose`, `template`, `status`, `q`, `limit`, `offset`). |
| `GET` | `/email-logs/options` | Bearer JWT (`admin` only) | Returns distinct purposes and templates for filter dropdowns. |
| `GET` | `/email-logs/:id` | Bearer JWT (`admin` only) | Returns the full stored email log including message body and server response. |
| `POST` | `/email-logs/:id/resend` | Bearer JWT (`admin` only) | Resends the stored message and creates a new log entry marked as a resend. |

`POST /send` body:

```json
{
  "to": "user@example.com",
  "cc": ["manager@example.com"],
  "bcc": ["archive@example.com"],
  "replyTo": "support@example.com",
  "subject": "Test sonucunuz hazır",
  "text": "Test sonucunuzu panelden görüntüleyebilirsiniz.",
  "html": "<p>Test sonucunuzu panelden görüntüleyebilirsiniz.</p>",
  "templateKey": "result",
  "templateName": "Sonuç Bildirimi",
  "purposeKey": "participant_result",
  "purposeLabel": "Katılımcı Sonuç Bildirimi"
}
```

`to` is required. At least one of `text` or `html` is required. The sender is always
`SMTP_FROM` (or `SMTP_USER` when `SMTP_FROM` is empty); clients cannot override it.
`templateKey`/`templateName`/`purposeKey`/`purposeLabel` are optional logging metadata;
when omitted the entry is stored as a manual/custom email. The logged sender user is
taken from the authenticated JWT.

`POST /password-reset/request` body:

```json
{ "email": "user@example.com" }
```

The endpoint returns the same generic success response for unknown addresses
and for active accounts once the email is sent, so it does not reveal whether an
account exists. For active users it creates a one-time token in
`password_reset_tokens` (stored as a SHA-256 hash), emails a link to
`/admin/reset-password.html?token=...`, and expires previous unused tokens. The
reset page completes the flow through the `public.reset_password` RPC. Requests
are rate limited to 5 per 15 minutes per IP/email pair. This endpoint requires
the `16_email_flows.sql` migration and `PGRST_DB_URI`.

## Sent email logs

Every send through `POST /send`, `POST /password-reset/request`, the scheduler
and `POST /email-logs/:id/resend` is recorded in `public.email_logs`
(`database/17_email_logs.sql`). Each row stores the date, template, purpose,
recipients, subject, full text/HTML body, sender user, SMTP host/port/user/from,
accepted/rejected recipients, message ID, server response (or error message),
and a link to the original row when it is a resend. Failures are logged with
`status = 'failed'` as well, so failed attempts and SMTP responses can be
audited.

The table is revoked from `PUBLIC`, `anon` and `authenticated`; it is read and
written only by `mail_service` (through `PGRST_DB_URI`). Admin users manage the
logs from `/admin/email-logs.html`. Both the page and the `/email-logs` API
endpoints require the `admin` role. The page supports date, purpose, template,
status and free-text filters, full message inspection, and resending any stored
message. For emails containing time-limited links (for example password
reset), resending sends the stored content, so the old link may already be
expired or used; request a new password reset instead.

## Environment

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3100` | HTTP port |
| `JWT_SECRET` | — | Must match the PostgREST JWT secret |
| `SMTP_HOST` | — | SMTP server hostname, for example `smtp.gmail.com` |
| `SMTP_PORT` | `587` | SMTP port (`465` for implicit TLS, `587` for STARTTLS) |
| `SMTP_USER` | — | SMTP username / login |
| `SMTP_PASSWORD` | — | SMTP password or API key. `SMTP_KEY` and `SMTP_PASS` are accepted aliases. |
| `SMTP_SECURE` | port `465` | Set `true` for implicit TLS, `false` for STARTTLS |
| `SMTP_FROM` | `SMTP_USER` | Optional sender address |
| `SMTP_MAX_CONNECTIONS` | `3` | Nodemailer pool size |
| `SMTP_MAX_MESSAGES` | `100` | Messages per pooled connection |
| `SMTP_CONNECTION_TIMEOUT_MS` | `15000` | Connection timeout |
| `SMTP_GREETING_TIMEOUT_MS` | `15000` | SMTP greeting timeout |
| `SMTP_SOCKET_TIMEOUT_MS` | `30000` | Socket timeout |
| `MAIL_BODY_LIMIT` | `2mb` | Maximum JSON request body size |
| `PGRST_DB_URI` | — | PostgreSQL connection URI (same database as PostgREST). Required for password reset, scheduled email jobs and email logging. |
| `APP_BASE_URL` | request headers | Public site URL used to build links in emails, for example `https://example.com`. Recommended in production. |
| `APP_TIMEZONE` | `Europe/Istanbul` | Timezone used by the notification/daily report scheduler and date formatting. |
| `EMAIL_JOB_INTERVAL_MS` | `60000` | Scheduler polling interval in milliseconds (minimum `5000`). |
| `PASSWORD_RESET_TTL_MINUTES` | `60` | Password reset link validity in minutes. |

If `SMTP_HOST`, `SMTP_USER` or `SMTP_PASSWORD` is empty, the service still starts
but `GET /health` reports `configured: false`, `POST /send` returns `503`, and the
password reset endpoint is disabled with `503`.

## Scheduled notifications

When `PGRST_DB_URI` is configured, the service starts a lightweight scheduler
inside the Node process. It reads these keys from `public.settings`:

- `email_notifications` (`true`/`false`) and `notification_email` (comma or
  semicolon separated recipients)
- `daily_report` (`true`/`false`) and `daily_report_time` (`HH:MM`, interpreted
  in `APP_TIMEZONE`)
- `contact_info` (used as `{{ILETISIM_BILGISI}}` in participant letters)

Job state is stored in `public.email_job_state`. Completion notifications are
sent when one or more tests become `completed`; daily reports are sent once per
local day after `daily_report_time`. The scheduler only updates the "last sent"
markers after a successful send. Admins manage these values at
`/admin/settings-notifications.html`.

## nginx

nginx proxies `/api/mail/` to this service, so the public endpoint is:

```text
POST /api/mail/send
GET  /api/mail/health
POST /api/mail/password-reset/request
GET  /api/mail/email-logs
GET  /api/mail/email-logs/options
GET  /api/mail/email-logs/:id
POST /api/mail/email-logs/:id/resend
```

## Usage from the frontend

Load `frontend/assets/js/mail-service.js` after `pg-config.js`:

```html
<script src="../assets/js/pg-config.js"></script>
<script src="../assets/js/mail-service.js"></script>
<script>
  await window.MailService.send({
    to: 'user@example.com',
    subject: 'Test',
    text: 'Merhaba'
  });
</script>
```

## Usage from Node

`mailer.js` can also be imported directly by another service:

```js
import { sendMail } from './mail_service/mailer.js';

await sendMail({
  to: 'user@example.com',
  subject: 'Test',
  text: 'Merhaba'
});
```

## Local build

```bash
docker compose build mail_service
docker compose up -d mail_service nginx
curl http://127.0.0.1:3100/health
```

SMTP credentials and, for password reset, notifications and email logs,
`PGRST_DB_URI` must be set in the root `.env` file. See `env.example`.
