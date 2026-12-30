-- Migration: email flows
--
-- Adds the database pieces required by the email features:
--   * participant email addresses (invite / reminder / result letters)
--   * password reset tokens and the anonymous reset_password RPC
--   * defaults for notification / daily report settings
--   * internal state used by mail_service's notification scheduler
--   * settings-notifications page permission
--
-- Idempotent: safe to run on every deployment
-- (see scripts/init-db.sh -> POST /execute/migrations).

ALTER TABLE public.participants
    ADD COLUMN IF NOT EXISTS email varchar(320);

CREATE TABLE IF NOT EXISTS public.password_reset_tokens (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    created timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user
    ON public.password_reset_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_expires
    ON public.password_reset_tokens(expires_at);

-- Only mail_service (database owner) and the SECURITY DEFINER RPC below touch
-- reset tokens. The default privileges created by 02_postgrest_setup.sql would
-- otherwise expose new tables to anon/authenticated.
REVOKE ALL ON TABLE public.password_reset_tokens FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;

CREATE TABLE IF NOT EXISTS public.email_job_state (
    state_key text PRIMARY KEY,
    state_value text,
    updated timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON TABLE public.email_job_state FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;

CREATE OR REPLACE FUNCTION public.reset_password(reset_token text, new_password text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    token_row public.password_reset_tokens%ROWTYPE;
BEGIN
    IF reset_token IS NULL OR length(btrim(reset_token)) = 0 THEN
        RAISE EXCEPTION 'Invalid reset token';
    END IF;

    IF new_password IS NULL OR length(new_password) < 6 THEN
        RAISE EXCEPTION 'Password must be at least 6 characters';
    END IF;

    SELECT t.* INTO token_row
    FROM public.password_reset_tokens t
    JOIN public.users u ON u.id = t.user_id
    WHERE t.token_hash = encode(digest(reset_token, 'sha256'), 'hex')
      AND t.used_at IS NULL
      AND t.expires_at > NOW()
      AND u.is_active = true
    LIMIT 1
    FOR UPDATE OF t;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invalid or expired reset token';
    END IF;

    UPDATE public.users
    SET password_hash = crypt(new_password, gen_salt('bf', 12)),
        token_version = token_version + 1,
        updated = NOW()
    WHERE id = token_row.user_id;

    UPDATE public.password_reset_tokens
    SET used_at = NOW()
    WHERE user_id = token_row.user_id
      AND used_at IS NULL;

    RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.reset_password(text, text) FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
GRANT EXECUTE ON FUNCTION public.reset_password(text, text) TO anon;

INSERT INTO public.settings (setting_key, setting_value) VALUES
    ('email_notifications', 'true'),
    ('notification_email', ''),
    ('daily_report', 'false'),
    ('daily_report_time', '08:00'),
    ('contact_info', 'uzmanklinikpsikolog@selmaogulturk.com')
ON CONFLICT (setting_key) DO NOTHING;

INSERT INTO public.page_permissions (page_name, page_title, admin, psychologist)
VALUES ('settings-notifications', 'E-posta Bildirim Ayarları', true, false)
ON CONFLICT (page_name) DO NOTHING;

NOTIFY pgrst, 'reload schema';
