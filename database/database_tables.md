# Database Schema Documentation

This document is the single source of truth for the application database schema. It is generated from the numbered SQL migration scripts (`0*.sql`) located directly in the `database/` directory. If you need database information, read this file instead of the raw SQL scripts.

## Applying the Schema

The database is built in numeric order by `database/setup_runner.js`. The authoritative run order is:

| File | Purpose |
|------|---------|
| `00_create_anon.sql` | Enables `pgcrypto` and idempotently creates the `anon` / `authenticated` roles (safe on a restored dump) |
| `00_postgrest_setup.sql` | Legacy full copy of `02_postgrest_setup.sql`; kept for manual/repair use and **not** auto-run before `01_schema.sql` |
| `01_schema.sql` | Creates all tables, indexes, triggers, constraints, seed admin users |
| `02_postgrest_setup.sql` | Creates the `api` schema, auth/RPC functions and grants (run after `01_schema.sql`) |
| `03_taskdefinitions.sql` | Seeds 44 `task_definitions` rows |
| `04_data.sql` | Seeds categories, questions, scoring keys, t-score params, interpretations, KVKK, page content, settings |
| `05_setup_admin.sql` | Activates seed admin/psychologist users |
| `06_page_permissions.sql` | Creates `page_permissions` table, trigger, and 13 default rows |
| `07_add_session_code.sql` | Adds `session_code` and `current_index` to `test_results` |
| `08_page_permissions_incomplete_tests.sql` | Adds `incomplete-tests` page permission |
| `09_fix_update_updated_column.sql` | Redefines the `update_updated_column()` trigger function |
| `10_personal_info_references.sql` | Creates personal-info reference tables and `settings-personal-info` permission |
| `11_drop_institution_name.sql` | Drops the legacy `institution_name` column |
| `12_page_permissions_interpretations.sql` | Ensures the `settings-interpretations` page permission exists |
| `13_psychologists.sql` | Creates and seeds the `psychologists` table, psychologist page content, and `settings-psychologists` permission |
| `14_files.sql` | Creates the `files` media metadata table and `settings-media` permission |
| `16_email_flows.sql` | Adds `participants.email`, password reset tokens/RPC, notification job state, email settings defaults, and the `settings-notifications` permission |
| `17_email_logs.sql` | Creates the `email_logs` sent-email audit table and the admin-only `email-logs` page permission |

Note: `00_postgrest_setup.sql` and `02_postgrest_setup.sql` contain the same API setup. The runner only auto-runs `02_postgrest_setup.sql` after `01_schema.sql`; `00_postgrest_setup.sql` is a legacy copy that requires the tables to exist already.

## Roles & Schemas

### Database Roles
- `anon` — Unauthenticated access. Used by the public site and the participant-facing front-end (personal-info, test pages). Can read/insert/update `participants` and `test_results`, read `questions`, `reports`, `kvkk`, `test_results_min`, `page_content`, `psychologists` (and the personal-info reference tables), and execute `api.login()` / `public.reset_password()`. Has no access to `password_reset_tokens`, `email_job_state` or `email_logs`.
- `authenticated` — Logged-in users (psychologists/admins). Full CRUD on all `public` tables (except the internal email tables) and executes `api` functions plus `public.reset_password()`.

### Schemas
- `public` — All application tables. Also the **default** PostgREST schema (`db-schemas = "public,api"`), so `/api/page_content` works without an `Accept-Profile` header.
- `api` — Auth/RPC functions. Exposed as a secondary profile; `public.login()` / `public.me()` are thin wrappers kept for clients that call `/rpc/login` and `/rpc/me` without a profile header.

## Tables

### 1. `users`
Application users (psychologists and admins).
- `id` (uuid) - PK, defaults to `gen_random_uuid()`
- `email` (varchar(255)) - Required, Unique
- `password_hash` (varchar(255)) - Required (bcrypt)
- `role` (varchar(20)) - Required, default `'psychologist'`, CHECK (`admin`, `psychologist`)
- `name` (varchar(200))
- `is_active` (boolean) - default `true`
- `last_login` (timestamptz)
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`

Indexes: `idx_users_email`, `idx_users_role`.

### 2. `participants`
Individuals taking the test.
- `id` (uuid) - PK, defaults to `gen_random_uuid()`
- `first_name` (varchar(100)) - Required
- `last_name` (varchar(100)) - Required
- `tc_no` (varchar(11)) - Unique
- `email` (varchar(320)) - Participant email for invites/reminders/results letters (added by `16_email_flows.sql`)
- `gender` (varchar(10)) - CHECK (`erkek`, `kadin`, `other`)
- `age` (integer) - CHECK (`0 <= age <= 150`)
- `institution_code` (varchar(50))
- `institution_name` (varchar(200))
- `profession` (varchar(100))
- `education` (varchar(50))
- `marital_status` (varchar(50))
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`

Indexes: `idx_participants_tc_no`, `idx_participants_created`.

### 3. `test_results`
Stores the results of tests taken by participants.
- `id` (uuid) - PK, defaults to `gen_random_uuid()`
- `participant_id` (uuid) - FK → `participants(id)` ON DELETE SET NULL
- `test_answers` (jsonb) - Required, default `'{}'`
- `start_time` (timestamptz)
- `end_time` (timestamptz)
- `dont_know_count` (integer) - default `0`
- `completed_questions` (integer) - default `0`
- `total_questions` (integer) - default `567`
- `test_type` (varchar(50)) - default `'MMPI'`
- `test_version` (varchar(20)) - default `'1.0'`
- `status` (varchar(20)) - default `'completed'`, CHECK (`started`, `in_progress`, `completed`, `abandoned`)
- `session_code` (varchar(11)) - added by `07_add_session_code.sql`; used for participant resume lookup
- `current_index` (integer) - default `0`; added by `07_add_session_code.sql`
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`

Owner: `anon`. Indexes: `idx_test_results_created`, `idx_test_results_session_code`.

### 4. `question_category`
Categories for MMPI questions.
- `id` (serial) - PK
- `name` (varchar(100)) - Required, Unique
- `sort_order` (integer) - default `0`
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`

Seed data: `Genel`, `Aile`, `Sağlık`, `Cinsellik`, `Duygusal`, `Sosyal`.

### 5. `questions`
The MMPI questions.
- `id` (uuid) - PK, defaults to `gen_random_uuid()`
- `question_number` (integer) - Required, Unique
- `question_text` (text) - Required
- `category_id` (integer) - FK → `question_category(id)` ON DELETE SET NULL
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`

Indexes: `idx_questions_number`, `idx_questions_category`. Seed data: 566 questions.

### 6. `reports`
Generated evaluation reports for test results.
- `id` (uuid) - PK, defaults to `gen_random_uuid()`
- `test_result_id` (uuid) - FK → `test_results(id)` ON DELETE CASCADE
- `participant_id` (uuid) - FK → `participants(id)` ON DELETE SET NULL
- `report_content` (jsonb) - Required, default `'{}'`
- `report_type` (varchar(50)) - default `'standard'`
- `generated_by` (varchar(100))
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`
- `psychologist_name` (text) - psychologist who prepared the evaluation
- `evaluation_date` (date)
- `participation` (text) - participation assessment
- `validity` (text) - validity assessment
- `additional_evaluation_note` (text) - optional extra note
- `pdp_results` (jsonb) - PDP parameter results
- `task_definitions_evaluation` (jsonb) - task/role suitability evaluation
- `evaluation_process` (text)
- `measurement_process` (text)
- `competency_evaluation` (jsonb) - competency evaluation
- `session_need_status` (text) - session need assessment
- `session_explanation` (text)
- `data_usage_recommendations` (text)

Indexes: `idx_reports_test_result`, `idx_reports_participant`, `idx_reports_created`.

### 7. `scoring_keys`
Maps questions to scales with the answer that scores a point.
- `id` (serial) - PK
- `scale_name` (varchar(10)) - Required (L, F, K, Hs, D, Hy, Pd, Mf, Pa, Pt, Sc, Ma, Si)
- `question_number` (integer) - Required
- `scoring_answer` (varchar(20)) - Required, CHECK (`Doğru`, `Yanlış`)
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`
- UNIQUE (`scale_name`, `question_number`)

Indexes: `idx_scoring_keys_scale`, `idx_scoring_keys_question`. Seed data covers all 13 scales.

### 8. `t_score_norms`
Normative mappings from raw scores to T-scores.
- `id` (bigserial) - PK
- `test_version` (text) - Required, default `'MMPI'`
- `locale` (text) - Required, default `'TR'`
- `scale_name` (text) - Required
- `gender` (text) - Required, CHECK (`male`, `female`)
- `raw_score` (integer) - Required, CHECK (`>= 0`)
- `t_score` (integer) - Required, CHECK (`20 <= t_score <= 120`)
- `age_group` (text) - default `'adult'`
- `notes` (text)
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`
- UNIQUE (`test_version`, `locale`, `scale_name`, `gender`, `raw_score`)

Indexes: `idx_tnorm_lookup(scale_name, gender, raw_score)`. Note: this table has no seed data in the migration scripts.

### 9. `t_score_params`
Parameters (mean, standard deviation, K correction) for T-score calculation.
- `id` (bigserial) - PK
- `test_version` (text) - Required, default `'MMPI'`
- `locale` (text) - Required, default `'TR'`
- `age_group` (text) - Required, default `'adult'`
- `scale_name` (text) - Required
- `gender` (text) - Required, CHECK (`male`, `female`)
- `mean_m` (numeric(6,2)) - Required
- `sd` (numeric(6,2)) - Required
- `k_correction` (numeric(4,2)) - default `0`
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`
- UNIQUE (`test_version`, `locale`, `age_group`, `scale_name`, `gender`)

Seed data: 26 rows (13 scales × 2 genders).

### 10. `mmpi_interpretations`
Interpretation texts based on MMPI scale T-score ranges.
- `id` (serial) - PK
- `scale_name` (varchar(10)) - Required (L, F, K, Hs, D, Hy, Pd, Mf, Pa, Pt, Sc, Ma, Si)
- `min_t_score` (integer) - Required
- `max_t_score` (integer) - Required
- `description` (text) - Required
- `category` (varchar(20)) - Required, CHECK (`validity`, `clinical`)
- `gender` (varchar(10)) - used for gender-specific scales (e.g. `Mf`)
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`

Indexes: `idx_mmpi_int_scale`, `idx_mmpi_int_range(scale_name, min_t_score, max_t_score)`. Seed data: 56 rows (50 non-gender-specific + 6 `Mf` rows split by male/female).

### 11. `page_content`
Dynamic content for public pages.
- `id` (integer) - PK
- `page_key` (varchar(50)) - Required, Unique
- `page_title` (varchar(255)) - Required, default `''`
- `page_subtitle` (text) - default `''`
- `page_body` (text) - default `''`
- `updated` (timestamptz) - default `now()`

Owner: `anon`. Seed data: `gizlilik`, `kullanim`, `hakkimizda`.

### 12. `kvkk`
KVKK (Personal Data Protection) consent text.
- `id` (serial) - PK
- `kvkk_title` (text)
- `kvkk_text` (text) - Required
- `kvkk_required` (boolean) - default `true`
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`

Seed data: 1 KVKK consent row.

### 13. `task_definitions`
Predefined security/competency tasks used in psychologist evaluations.
- `id` (uuid) - PK, defaults to `gen_random_uuid()`
- `task_number` (integer) - Required (1–44)
- `task_description` (text)
- `is_active` (boolean) - default `true`
- `category` (varchar(100)) - e.g. `'security'`
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`

Indexes: `idx_task_definitions_id`. Seed data: 44 rows (category `security`).

### 14. `settings`
General application settings (key-value).
- `id` (serial) - PK
- `setting_key` (varchar(100)) - Required, Unique
- `setting_value` (text)
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`

Seed data: `test_version=MMPI`, `max_dont_know=10`, `auto_save_interval=30000`, `app_name=MMPI Psikolojik Degerlendirme Sistemi`. Migration `16_email_flows.sql` adds `email_notifications=true`, `notification_email=''`, `daily_report=false`, `daily_report_time=08:00`, and `contact_info=uzmanklinikpsikolog@selmaogulturk.com`. Letter templates are stored under `letter_template_invite`, `letter_template_result`, and `letter_template_reminder`.

### 15. `sessions`
Authentication sessions (replaces PG_API Auth sessions).
- `id` (uuid) - PK, defaults to `gen_random_uuid()`
- `user_id` (uuid) - Required, FK → `users(id)` ON DELETE CASCADE
- `token` (varchar(512)) - Required, Unique
- `expires_at` (timestamptz) - Required
- `created` (timestamptz) - default `now()`

Indexes: `idx_sessions_token`, `idx_sessions_user`. Note: the migration scripts no longer seed sessions; authentication is JWT-based.

### 16. `page_permissions`
Role-based permission control per page. Created by `06_page_permissions.sql`.
- `id` (uuid) - PK, defaults to `gen_random_uuid()`
- `page_name` (varchar(100)) - Required, Unique
- `page_title` (varchar(200)) - Required
- `admin` (boolean) - Required, default `true`
- `psychologist` (boolean) - Required, default `true`
- `created` (timestamptz) - default `now()`
- `updated` (timestamptz) - default `now()`

Owner: `anon`. Seed data (20 rows across `06`, `08`, `10`, `13`, `14`, `16`, and `17`):

| page_name | admin | psychologist |
|-----------|:-----:|:------------:|
| dashboard | ✓ | ✓ |
| test-results | ✓ | ✓ |
| reports | ✓ | ✓ |
| questions | ✓ | ✓ |
| task-definitions | ✓ | ✓ |
| analytics | ✓ | ✓ |
| settings | ✓ | ✓ |
| settings-kvkk | ✓ | ✓ |
| settings-letters | ✓ | ✓ |
| settings-pages | ✓ | ✓ |
| settings-psychologists | ✓ | ✓ |
| settings-media | ✓ | ✓ |
| settings-admins | ✓ | ✗ |
| settings-notifications | ✓ | ✗ |
| email-logs | ✓ | ✗ |
| settings-categories | ✓ | ✗ |
| settings-debug | ✓ | ✗ |
| settings-interpretations | ✓ | ✗ |
| settings-personal-info | ✓ | ✗ |
| incomplete-tests | ✓ | ✓ |

### 17. `psychologists`
Public psychologist profiles rendered on `psikologlarimiz.html` and `psikolog-<slug>.html`. Created by `13_psychologists.sql`.
- `id` (serial) - PK
- `slug` (varchar(100)) - Required, Unique, used to match the profile page
- `full_name` (varchar(255)) - Required
- `title_prefix` (varchar(50)) - default `'Psk.'`
- `headline` (varchar(255)) - subtitle shown on the list card
- `profile_headline` (varchar(255)) - subtitle shown on the profile header
- `sidebar_tagline` (varchar(255)) - short tagline under the sidebar name
- `photo_url` (text) - profile photo path or URL
- `card_summary` (text) - short summary on the list card
- `card_badges` (text) - newline-separated badge labels
- `about` (text) - HTML biography
- `education`, `languages`, `approach`, `interests`, `services`, `certificates` (text) - newline-separated lists
- `gallery_image_url`, `gallery_link_url`, `gallery_note` (text)
- `location`, `address`, `phone`, `mobile` (text)
- `appointment_url`, `website_url`, `instagram_url`, `linkedin_url`, `maps_url` (text)
- `is_active` (boolean) - Required, default `true`
- `display_order` (integer) - Required, default `0`
- `created`, `updated` (timestamptz) - default `now()`

Index: `idx_psychologists_active_order(is_active, display_order)`. Owner: `anon`. Grants: `SELECT` to `anon`, `ALL` to `authenticated`. Seed data: 1 row (`selma-ogulturk`).

### 18. `files`
Metadata for files uploaded through `upload_service`. The binaries themselves are stored on disk under the `uploads/` volume and served by nginx at `/uploads/`. Created by `14_files.sql`.
- `id` (uuid) - PK, defaults to `gen_random_uuid()`; also used as the stored filename
- `original_name` (text) - Required, original client filename
- `stored_name` (text) - Required, generated filename on disk (UUID + extension)
- `stored_path` (text) - Required, path relative to the upload root (`YYYY/MM/<uuid>.<ext>`)
- `url` (text) - Required, public URL (`/uploads/YYYY/MM/<uuid>.<ext>`)
- `mime_type` (text) - Required, one of `image/jpeg`, `image/png`, `image/webp`, `image/gif`, `application/pdf`
- `size_bytes` (bigint) - Required
- `category` (text) - Required, default `'general'` (e.g. `psychologist-photo`, `psychologist-gallery`)
- `uploaded_by` (uuid) - FK → `users(id)` ON DELETE SET NULL
- `created`, `updated` (timestamptz) - default `now()`

Indexes: `idx_files_created(created DESC)`, `idx_files_category(category)`. Owner: database migration role (not `anon`). Grants: no access for `anon`, `ALL` to `authenticated` (only `upload_service` writes this table; the admin UI goes through the service).

### 19. `password_reset_tokens`
One-time password reset tokens issued by `mail_service`. Created by `16_email_flows.sql`.
- `id` (uuid) - PK, defaults to `gen_random_uuid()`
- `user_id` (uuid) - Required, FK → `users(id)` ON DELETE CASCADE
- `token_hash` (text) - Required, Unique; SHA-256 hex digest of the emailed token
- `expires_at` (timestamptz) - Required
- `used_at` (timestamptz) - set when the token is consumed or superseded
- `created` (timestamptz) - default `now()`

Indexes: `idx_password_reset_tokens_user`, `idx_password_reset_tokens_expires`. Grants: revoked from `PUBLIC`, `anon`, and `authenticated`; only the database role used by `mail_service` and the `SECURITY DEFINER` `reset_password()` RPC touch this table.

### 20. `email_job_state`
Scheduler state for `mail_service` notification and daily report jobs. Created by `16_email_flows.sql`.
- `state_key` (text) - PK (`last_completed_test_at`, `daily_report_last_sent`)
- `state_value` (text) - last processed timestamp / date
- `updated` (timestamptz) - default `now()`

Grants: revoked from `PUBLIC`, `anon`, and `authenticated`; used only by `mail_service`.

### 21. `email_logs`
Audit log of every email attempt made through `mail_service` (successful and failed). Created by `17_email_logs.sql`.
- `id` (uuid) - PK, defaults to `gen_random_uuid()`
- `created` (timestamptz) - default `now()`
- `template_key` (varchar(100)) - template identifier (`invite`, `result`, `reminder`, `password_reset`, etc.)
- `template_name` (varchar(200)) - human-readable template label
- `purpose_key` (varchar(100)) - purpose identifier (`participant_result`, `password_reset`, `daily_report`, etc.)
- `purpose_label` (varchar(200)) - human-readable purpose label
- `status` (varchar(20)) - CHECK (`sent`, `failed`)
- `to_addresses`, `cc_addresses`, `bcc_addresses`, `reply_to_addresses` (jsonb) - address arrays, default `'[]'`
- `subject` (text) - Required, default `''`
- `text_body` (text) - plain-text message body
- `html_body` (text) - HTML message body
- `sender_user_id` (uuid) - FK → `users(id)` ON DELETE SET NULL; null for anonymous/system sends
- `sender_name` (varchar(200)), `sender_email` (varchar(320)), `sender_role` (varchar(50)) - sender user snapshot
- `smtp_host` (varchar(255)), `smtp_port` (integer), `smtp_user` (varchar(320)), `smtp_from` (varchar(320)) - SMTP server/account snapshot
- `server_response` (text) - Nodemailer/SMTP response on success or error message on failure
- `message_id` (text) - SMTP message ID
- `accepted`, `rejected` (jsonb) - accepted/rejected recipient arrays
- `is_resend` (boolean) - default `false`
- `original_email_id` (uuid) - FK → `email_logs(id)` ON DELETE SET NULL for resend entries

Indexes: `idx_email_logs_created(created DESC)`, `idx_email_logs_purpose(purpose_key)`, `idx_email_logs_template(template_key)`, `idx_email_logs_status(status)`, `idx_email_logs_sender(sender_user_id)`, `idx_email_logs_original(original_email_id)`. Grants: revoked from `PUBLIC`, `anon`, and `authenticated`; read/written only by `mail_service` and exposed to admins through `/api/mail/email-logs` (page `/admin/email-logs.html`).

## Views

### `test_results_min`
Lightweight view over `test_results` for duplicate-test detection.
- Columns: `id`, `participant_id`, `status`, `created`

## Functions

### `public.update_updated_column()` (trigger function)
Auto-updates timestamp columns on row modification. Sets `updated` to `NOW()`. Final version defined in `09_fix_update_updated_column.sql`.

### `public.update_page_permissions_updated()` (trigger function)
Sets `updated = now()` on `page_permissions`.

### API Schema (`api`)
Functions for PostgREST auth (defined in `00_postgrest_setup.sql` / `02_postgrest_setup.sql`):
- `api.url_b64(data bytea)` → `text` — URL-safe base64 encoding.
- `api.sign_jwt(payload jsonb, secret text)` → `text` — HMAC-SHA256 JWT signing (pgcrypto, no pgjwt).
- `api.login(email text, password text)` → `text` — Email/password login; verifies bcrypt hash; returns JWT. SECURITY DEFINER. Exposed to `anon`.
- `api.me()` → `jsonb` — Current user info from JWT claims.
- `api.set_jwt_secret()` → `void` — Sets the JWT signing secret via the custom GUC `app.jwt_secret` (called by PostgREST `db-pre-request`).

### Public schema functions (admin RPCs + compatibility wrappers)
- `public.login(email text, password text)` → `text` — Wrapper for `api.login()`; keeps `/rpc/login` working when the default PostgREST schema is `public`. Executable by `anon`.
- `public.me()` → `jsonb` — Wrapper for `api.me()`; keeps `/rpc/me` working with the default schema `public`.
- `public.create_user(name text, email text, password text, role text DEFAULT 'psychologist')` → `jsonb` — Hashes password and inserts into `users`. SECURITY DEFINER. Executable by `authenticated`.
- `public.update_user(user_id uuid, name text DEFAULT NULL, email text DEFAULT NULL, role text DEFAULT NULL, password text DEFAULT NULL, is_active boolean DEFAULT NULL)` → `jsonb` — Updates only the provided fields. SECURITY DEFINER. Executable by `authenticated`.
- `public.reset_password(reset_token text, new_password text)` → `jsonb` — Consumes a valid, unused, unexpired reset token, updates the user's bcrypt password hash, and marks the user's unused tokens as used. SECURITY DEFINER. Executable by `anon` and `authenticated`.

## Triggers

`update_updated_column()` (applied in `01_schema.sql`) on:
`users`, `participants`, `test_results`, `questions`, `reports`, `scoring_keys`, `t_score_norms`, `t_score_params`, `mmpi_interpretations`, `kvkk`, `task_definitions`, `question_category`, `settings`, `psychologists`, `files`.

Dedicated trigger on `page_permissions` (applied in `06_page_permissions.sql`):
- `trg_page_permissions_updated` → `public.update_page_permissions_updated()`

## PostgREST / Grants Summary

- `api` schema: USAGE granted to `anon` and `authenticated`; EXECUTE on `api.login` for `anon`; EXECUTE on all `api` functions for `authenticated`.
- `public` schema: USAGE for `anon` and `authenticated`.
- `anon` table grants: SELECT, INSERT, UPDATE on `participants` and `test_results`; SELECT on `questions`, `reports`, `kvkk`, `test_results_min`; USAGE on all sequences. Default privileges: SELECT, INSERT, UPDATE on new tables, except `password_reset_tokens`, `email_job_state` and `email_logs`, which are explicitly revoked.
- `authenticated`: ALL privileges on all `public` tables and sequences (except `password_reset_tokens`, `email_job_state` and `email_logs`, which are revoked in `16_email_flows.sql` / `17_email_logs.sql`; the email UI reads/writes `settings` only and uses mail_service for logs). Default privileges grant ALL to `authenticated` for new tables/sequences.
- `page_content`, `page_permissions`, `test_results` are owned by `anon`; all three (plus `reports`) get ALL grants to both `anon` and `authenticated`.

### JWT Payload
```json
{
  "role": "authenticated",
  "user_id": "UUID",
  "email": "...",
  "name": "...",
  "role_name": "admin|psychologist",
  "exp": <unix_timestamp + 24h>
}
```

## Seed Users

Inserted in `01_schema.sql` and activated in `05_setup_admin.sql`:
- `admin@psikolog.com` (role `admin`, name `Dr. Admin`)
- `psikolog1@psikolog.com` (role `psychologist`, name `Dr. Ayse Yilmaz`)

Password hashes are generated/overridden by the DB setup process; change them on first login.

## Upload Service

`upload_service/` is a small Express service (port `3099`) that stores uploaded files and their metadata:
- `POST /upload` — multipart `file` + optional `category`; requires a valid JWT with `role_name` `admin` or `psychologist`.
- `GET /files` — lists files (optional `category`, `limit`, `offset`); same auth.
- `DELETE /files/:id` — deletes the metadata row and the stored file; same auth.
- `GET /health` — verifies the database connection.

nginx exposes the service as `/api/upload`, `/api/uploads`, and `/api/uploads/<id>`, while the files themselves are served statically at `/uploads/`. Allowed types: `image/jpeg` (`image/jpg` alias), `image/png`, `image/webp`, `image/gif`, `application/pdf`.

## Additional Runtime Table

`system_init` is created by `database/setup_runner.js` (not by the SQL scripts). It tracks whether initial setup completed:
- `id` (serial) - PK
- `initialized_at` (timestamptz) - default `now()`
- `status` (varchar(50)) - default `'completed'`

## Relationship Diagram (Summary)
```
users ────────→ sessions            (1:N, via user_id)
users ────────→ files               (1:N, via uploaded_by)
participants ─→ test_results        (1:N, via participant_id)
participants ─→ reports             (1:N, via participant_id)
test_results ─→ reports             (1:N, via test_result_id)
question_category ─→ questions      (1:N, via category_id)
questions ─────→ scoring_keys       (1:N, via question_number)
scoring_keys ──→ t_score_norms      (N:1, via scale_name)
scoring_keys ──→ t_score_params     (N:1, via scale_name)
t_score_params ─→ mmpi_interpretations (N:1, via scale_name)
```