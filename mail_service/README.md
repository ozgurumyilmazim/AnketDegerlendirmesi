# Mail Service

Small Express service that sends transactional email through SMTP using Nodemailer.

## Responsibilities

- Send email with `POST /send`.
- Authenticate requests with the same JWT produced by `api.login()`.
- Read SMTP settings from environment variables (`.env`).
- Keep SMTP credentials on the server; never expose them to the browser.

## Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/health` | No | Returns `{ ok, configured }`. Add `?verify=1` to test the SMTP connection. |
| `POST` | `/send` | Bearer JWT (`admin` or `psychologist`) | Sends an email. |

`POST /send` body:

```json
{
  "to": "user@example.com",
  "cc": ["manager@example.com"],
  "bcc": ["archive@example.com"],
  "replyTo": "support@example.com",
  "subject": "Test sonucunuz hazır",
  "text": "Test sonucunuzu panelden görüntüleyebilirsiniz.",
  "html": "<p>Test sonucunuzu panelden görüntüleyebilirsiniz.</p>"
}
```

`to` is required. At least one of `text` or `html` is required. The sender is always
`SMTP_FROM` (or `SMTP_USER` when `SMTP_FROM` is empty); clients cannot override it.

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

If `SMTP_HOST`, `SMTP_USER` or `SMTP_PASSWORD` is empty, the service still starts
but `GET /health` reports `configured: false` and `POST /send` returns `503`.

## nginx

nginx proxies `/api/mail/` to this service, so the public endpoint is:

```text
POST /api/mail/send
GET  /api/mail/health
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

SMTP credentials must be set in the root `.env` file. See `env.example` and
`env.prod.example`.
