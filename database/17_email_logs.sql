-- Migration: sent email log
--
-- Stores every email attempt made through mail_service (successful or failed)
-- together with the template/purpose metadata, full message, sender user and
-- SMTP server details, and the SMTP server response.
--
-- The table is intentionally not exposed through PostgREST. It is read and
-- written only by mail_service (database owner) and exposed to admin users
-- through admin-only mail_service endpoints and /admin/email-logs.html.
--
-- Idempotent: safe to run on every deployment
-- (see scripts/init-db.sh -> POST /execute/migrations).

CREATE TABLE IF NOT EXISTS public.email_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created timestamptz NOT NULL DEFAULT now(),
    template_key varchar(100) NOT NULL DEFAULT 'custom',
    template_name varchar(200) NOT NULL DEFAULT 'Özel E-posta',
    purpose_key varchar(100) NOT NULL DEFAULT 'manual_email',
    purpose_label varchar(200) NOT NULL DEFAULT 'Manuel E-posta',
    status varchar(20) NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'failed')),
    to_addresses jsonb NOT NULL DEFAULT '[]'::jsonb,
    cc_addresses jsonb NOT NULL DEFAULT '[]'::jsonb,
    bcc_addresses jsonb NOT NULL DEFAULT '[]'::jsonb,
    reply_to_addresses jsonb NOT NULL DEFAULT '[]'::jsonb,
    subject text NOT NULL DEFAULT '',
    text_body text,
    html_body text,
    sender_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
    sender_name varchar(200),
    sender_email varchar(320),
    sender_role varchar(50),
    smtp_host varchar(255),
    smtp_port integer,
    smtp_user varchar(320),
    smtp_from varchar(320),
    server_response text,
    message_id text,
    accepted jsonb NOT NULL DEFAULT '[]'::jsonb,
    rejected jsonb NOT NULL DEFAULT '[]'::jsonb,
    is_resend boolean NOT NULL DEFAULT false,
    original_email_id uuid REFERENCES public.email_logs(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_email_logs_created
    ON public.email_logs(created DESC);
CREATE INDEX IF NOT EXISTS idx_email_logs_purpose
    ON public.email_logs(purpose_key);
CREATE INDEX IF NOT EXISTS idx_email_logs_template
    ON public.email_logs(template_key);
CREATE INDEX IF NOT EXISTS idx_email_logs_status
    ON public.email_logs(status);
CREATE INDEX IF NOT EXISTS idx_email_logs_sender
    ON public.email_logs(sender_user_id);
CREATE INDEX IF NOT EXISTS idx_email_logs_original
    ON public.email_logs(original_email_id);

-- Only mail_service (database owner) accesses email logs. Default privileges
-- from 02_postgrest_setup.sql would otherwise expose full message bodies and
-- server responses to anon/authenticated.
REVOKE ALL ON TABLE public.email_logs FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;

INSERT INTO public.page_permissions (page_name, page_title, admin, psychologist)
VALUES ('email-logs', 'Gönderilen E-postalar', true, false)
ON CONFLICT (page_name) DO NOTHING;

NOTIFY pgrst, 'reload schema';
