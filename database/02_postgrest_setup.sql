-- ============================================================
-- PostgREST Setup for MMPI Test System
-- Hardened baseline: least-privilege roles, RLS, SECURITY DEFINER
-- hardening, token revocation, participant RPC access and lockout.
-- Idempotent: safe to run on every deployment (02 on init, 18 on migrations).
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS api;

-- ============================================================
-- 1. Database roles
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'app_admin') THEN
    CREATE ROLE app_admin NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'app_psychologist') THEN
    CREATE ROLE app_psychologist NOINHERIT;
  END IF;
END
$$;

-- ============================================================
-- 2. Schema additions required by security hardening
-- ============================================================
-- Legacy scripts assigned some objects to the anon role. The owner bypasses
-- grants and RLS, so move every public object back to the migration role.
DO $$
DECLARE
  obj record;
BEGIN
  FOR obj IN
    SELECT c.relname, c.relkind
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles o ON o.oid = c.relowner
    WHERE n.nspname = 'public'
      AND o.rolname IN ('anon', 'authenticated')
  LOOP
    IF obj.relkind = 'S' THEN
      EXECUTE format('ALTER SEQUENCE public.%I OWNER TO %I', obj.relname, current_user);
    ELSIF obj.relkind IN ('r', 'p') THEN
      EXECUTE format('ALTER TABLE public.%I OWNER TO %I', obj.relname, current_user);
    ELSIF obj.relkind = 'v' THEN
      EXECUTE format('ALTER VIEW public.%I OWNER TO %I', obj.relname, current_user);
    END IF;
  END LOOP;
END
$$;

ALTER TABLE public.users
    ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.login_attempts (
    email text PRIMARY KEY,
    failed_count integer NOT NULL DEFAULT 0,
    locked_until timestamptz,
    last_attempt timestamptz NOT NULL DEFAULT now()
);

-- Deactivate the seeded account only while it still uses the known default
-- hash (SEC-02). Once an administrator sets a new password this never matches.
UPDATE public.users
SET is_active = false,
    token_version = token_version + 1,
    updated = now()
WHERE password_hash = '$2a$06$WqlMW65/Uh8Vxy6Gnlg6oecaH00CSJ2mn/3uueQl.oolKvmgdP54C'
  AND is_active = true;

UPDATE public.users
SET is_active = false,
    token_version = token_version + 1,
    updated = now()
WHERE role = 'psychologist'
  AND password_hash = '$2b$10$placeholder_psych_hash_change_me'
  AND is_active = true;

-- Safe admin-facing view without password hashes.
CREATE OR REPLACE VIEW public.users_admin_view AS
SELECT id, email, role, name, is_active, last_login, created, updated
FROM public.users;

-- ============================================================
-- 3. JWT helpers
-- ============================================================
CREATE OR REPLACE FUNCTION api.url_b64(data bytea)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN replace(replace(replace(replace(encode(data, 'base64'), E'\n', ''), '+', '-'), '/', '_'), '=', '');
END;
$$;

CREATE OR REPLACE FUNCTION api.b64url_decode_text(p_input text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  s text;
  pad integer;
BEGIN
  s := translate(COALESCE(p_input, ''), '-_', '+/');
  pad := (4 - (length(s) % 4)) % 4;
  IF pad > 0 THEN
    s := s || repeat('=', pad);
  END IF;
  RETURN convert_from(decode(s, 'base64'), 'UTF8');
END;
$$;

CREATE OR REPLACE FUNCTION api.sign_jwt(payload jsonb, secret text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  header_b64 text;
  payload_b64 text;
  signature_b64 text;
  signing_input text;
BEGIN
  header_b64 := api.url_b64(convert_to('{"alg":"HS256","typ":"JWT"}', 'utf8'));
  payload_b64 := api.url_b64(convert_to(payload::text, 'utf8'));
  signing_input := header_b64 || '.' || payload_b64;
  signature_b64 := api.url_b64(hmac(signing_input, secret, 'sha256'));
  RETURN signing_input || '.' || signature_b64;
END;
$$;

CREATE OR REPLACE FUNCTION api.jwt_secret()
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_secret text;
BEGIN
  v_secret := current_setting('app.jwt_secret', true);
  IF v_secret IS NULL OR v_secret = '' THEN
    RAISE EXCEPTION 'JWT secret not configured';
  END IF;
  RETURN v_secret;
END;
$$;

-- ============================================================
-- 4. Auth helpers and pre-request token revocation check
-- ============================================================
CREATE OR REPLACE FUNCTION api.require_admin()
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  claims jsonb;
BEGIN
  claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
  IF claims IS NULL
     OR COALESCE(claims->>'role_name', '') <> 'admin'
     OR COALESCE(claims->>'role', '') <> 'app_admin' THEN
    RAISE EXCEPTION 'Admin permission required' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION api.check_token_version()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  claims jsonb;
  v_role text;
  v_user_id uuid;
  v_user record;
BEGIN
  claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
  IF claims IS NULL THEN
    RETURN;
  END IF;

  v_role := COALESCE(claims->>'role', '');
  IF v_role IN ('', 'anon') THEN
    RETURN;
  END IF;

  IF v_role = 'authenticated' THEN
    RAISE EXCEPTION 'Invalid or expired token' USING ERRCODE = 'PT401';
  END IF;

  IF v_role NOT IN ('app_admin', 'app_psychologist') THEN
    RETURN;
  END IF;

  BEGIN
    v_user_id := NULLIF(claims->>'user_id', '')::uuid;
  EXCEPTION WHEN OTHERS THEN
    v_user_id := NULL;
  END;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Invalid or expired token' USING ERRCODE = 'PT401';
  END IF;

  SELECT role, is_active, token_version INTO v_user
  FROM public.users WHERE id = v_user_id;

  IF NOT FOUND
     OR v_user.is_active IS DISTINCT FROM true
     OR v_user.token_version::text IS DISTINCT FROM COALESCE(claims->>'token_version', '')
     OR v_user.role::text IS DISTINCT FROM COALESCE(claims->>'role_name', '') THEN
    RAISE EXCEPTION 'Invalid or expired token' USING ERRCODE = 'PT401';
  END IF;
END;
$$;

-- ============================================================
-- 5. Login with account lockout and role-mapped DB claims
-- ============================================================
CREATE OR REPLACE FUNCTION api.login(email text, password text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  user_record public.users%ROWTYPE;
  attempt public.login_attempts%ROWTYPE;
  token text;
  jwt_secret text;
  payload jsonb;
  v_email text;
  v_ok boolean;
  v_cost integer;
BEGIN
  v_email := lower(btrim(COALESCE(login.email, '')));
  IF v_email = '' OR password IS NULL THEN
    RAISE EXCEPTION 'Invalid email or password';
  END IF;

  -- Serialize attempts per e-mail.
  PERFORM pg_advisory_xact_lock(hashtextextended('login:' || v_email, 0));

  SELECT * INTO attempt FROM public.login_attempts WHERE login_attempts.email = v_email;
  IF FOUND AND attempt.locked_until IS NOT NULL AND attempt.locked_until > now() THEN
    RAISE EXCEPTION 'Invalid email or password';
  END IF;

  SELECT * INTO user_record FROM public.users WHERE lower(users.email) = v_email;
  v_ok := false;
  IF FOUND AND user_record.is_active = true
     AND user_record.password_hash LIKE '$2%' THEN
    v_ok := (user_record.password_hash = crypt(login.password, user_record.password_hash));
  END IF;

  IF NOT v_ok THEN
    IF FOUND THEN
      IF attempt.email IS NULL OR attempt.last_attempt < now() - interval '15 minutes'
         OR (attempt.locked_until IS NOT NULL AND attempt.locked_until <= now()) THEN
        INSERT INTO public.login_attempts (email, failed_count, locked_until, last_attempt)
        VALUES (v_email, 1, NULL, now())
        ON CONFLICT (email) DO UPDATE
          SET failed_count = 1, locked_until = NULL, last_attempt = now();
      ELSE
        UPDATE public.login_attempts
        SET failed_count = failed_count + 1,
            locked_until = CASE WHEN failed_count + 1 >= 5 THEN now() + interval '15 minutes' ELSE NULL END,
            last_attempt = now()
        WHERE login_attempts.email = v_email;
      END IF;
    END IF;
    RAISE EXCEPTION 'Invalid email or password';
  END IF;

  DELETE FROM public.login_attempts WHERE login_attempts.email = v_email;

  -- Upgrade weak-cost hashes on successful login.
  v_cost := NULL;
  BEGIN
    v_cost := split_part(user_record.password_hash, '$', 3)::integer;
  EXCEPTION WHEN OTHERS THEN
    v_cost := NULL;
  END;
  IF v_cost IS NOT NULL AND v_cost < 12 THEN
    UPDATE public.users
    SET password_hash = crypt(login.password, gen_salt('bf', 12)),
        updated = now()
    WHERE id = user_record.id;
  END IF;

  jwt_secret := api.jwt_secret();
  payload := jsonb_build_object(
    'role', CASE user_record.role WHEN 'admin' THEN 'app_admin' ELSE 'app_psychologist' END,
    'role_name', user_record.role,
    'user_id', user_record.id,
    'email', user_record.email,
    'name', user_record.name,
    'token_version', user_record.token_version,
    'iat', extract(epoch from now())::bigint,
    'exp', extract(epoch from now() + interval '2 hours')::bigint
  );
  token := api.sign_jwt(payload, jwt_secret);

  UPDATE public.users SET last_login = NOW() WHERE id = user_record.id;

  RETURN token;
END;
$$;

-- ============================================================
-- 6. Current user endpoint
-- ============================================================
CREATE OR REPLACE FUNCTION api.me()
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', current_setting('request.jwt.claims', true)::jsonb ->> 'user_id',
    'email', current_setting('request.jwt.claims', true)::jsonb ->> 'email',
    'name', current_setting('request.jwt.claims', true)::jsonb ->> 'name',
    'role', current_setting('request.jwt.claims', true)::jsonb ->> 'role_name'
  );
$$;

-- ============================================================
-- 7. Participant session helpers and RPCs
-- ============================================================
CREATE OR REPLACE FUNCTION api.generate_session_code()
RETURNS text
LANGUAGE sql
VOLATILE
SET search_path = public, pg_temp
AS $$
  SELECT string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::integer, 1), '')
  FROM generate_series(1, 11);
$$;

CREATE OR REPLACE FUNCTION api.issue_participant_token(p_participant_id uuid, p_test_result_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_secret text;
  v_payload jsonb;
BEGIN
  v_secret := api.jwt_secret();
  v_payload := jsonb_build_object(
    'role', 'participant',
    'purpose', 'participant',
    'participant_id', p_participant_id,
    'test_result_id', p_test_result_id,
    'iat', extract(epoch from now())::bigint,
    'exp', extract(epoch from now() + interval '12 hours')::bigint
  );
  RETURN api.sign_jwt(v_payload, v_secret);
END;
$$;

CREATE OR REPLACE FUNCTION api.verify_participant_token(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  parts text[];
  v_expected text;
  v_payload jsonb;
  v_secret text;
BEGIN
  IF p_token IS NULL OR p_token = '' THEN
    RAISE EXCEPTION 'Invalid participant session' USING ERRCODE = 'PT401';
  END IF;
  parts := string_to_array(p_token, '.');
  IF array_length(parts, 1) IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'Invalid participant session' USING ERRCODE = 'PT401';
  END IF;

  v_secret := api.jwt_secret();
  v_expected := api.url_b64(hmac(parts[1] || '.' || parts[2], v_secret, 'sha256'));
  IF v_expected IS DISTINCT FROM parts[3] THEN
    RAISE EXCEPTION 'Invalid participant session' USING ERRCODE = 'PT401';
  END IF;

  BEGIN
    v_payload := api.b64url_decode_text(parts[2])::jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Invalid participant session' USING ERRCODE = 'PT401';
  END;

  IF COALESCE(v_payload->>'purpose', '') <> 'participant'
     OR COALESCE(v_payload->>'participant_id', '') = ''
     OR COALESCE(v_payload->>'test_result_id', '') = ''
     OR COALESCE((v_payload->>'exp')::bigint, 0) <= extract(epoch from now())::bigint THEN
    RAISE EXCEPTION 'Invalid participant session' USING ERRCODE = 'PT401';
  END IF;

  RETURN v_payload;
END;
$$;

CREATE OR REPLACE FUNCTION api.participant_precheck(p_tc_no text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_participant_id uuid;
  v_completed record;
BEGIN
  IF p_tc_no IS NULL OR p_tc_no !~ '^[0-9]{11}$' THEN
    RETURN jsonb_build_object('exists', false, 'completed', false);
  END IF;

  SELECT id INTO v_participant_id FROM public.participants WHERE tc_no = p_tc_no LIMIT 1;
  IF v_participant_id IS NULL THEN
    RETURN jsonb_build_object('exists', false, 'completed', false);
  END IF;

  SELECT id, created, status INTO v_completed
  FROM public.test_results
  WHERE participant_id = v_participant_id AND status = 'completed'
  ORDER BY created DESC
  LIMIT 1;

  RETURN jsonb_build_object(
    'exists', true,
    'completed', v_completed.id IS NOT NULL,
    'completed_at', CASE WHEN v_completed.id IS NOT NULL THEN to_jsonb(v_completed.created) ELSE NULL END,
    'status', CASE WHEN v_completed.id IS NOT NULL THEN v_completed.status ELSE NULL END
  );
END;
$$;

CREATE OR REPLACE FUNCTION api.participant_start(p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tc text;
  v_participant public.participants%ROWTYPE;
  v_test public.test_results%ROWTYPE;
  v_completed boolean;
  v_token text;
  v_session_code text;
BEGIN
  IF p_data IS NULL THEN
    RAISE EXCEPTION 'Participant data is required';
  END IF;
  v_tc := btrim(COALESCE(p_data->>'tcNo', p_data->>'tc_no', ''));
  IF v_tc !~ '^[0-9]{11}$' THEN
    RAISE EXCEPTION 'Invalid TC number';
  END IF;
  IF COALESCE(btrim(p_data->>'firstName'), '') = '' OR COALESCE(btrim(p_data->>'lastName'), '') = '' THEN
    RAISE EXCEPTION 'First and last name are required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('participant:' || v_tc, 0));

  SELECT * INTO v_participant FROM public.participants WHERE tc_no = v_tc LIMIT 1;
  IF FOUND THEN
    SELECT EXISTS (
      SELECT 1 FROM public.test_results
      WHERE participant_id = v_participant.id AND status = 'completed'
    ) INTO v_completed;
    IF v_completed THEN
      RAISE EXCEPTION 'A test has already been completed for this participant';
    END IF;

    UPDATE public.participants SET
      first_name = COALESCE(NULLIF(btrim(p_data->>'firstName'), ''), first_name),
      last_name = COALESCE(NULLIF(btrim(p_data->>'lastName'), ''), last_name),
      email = COALESCE(NULLIF(btrim(p_data->>'email'), ''), email),
      gender = COALESCE(NULLIF(p_data->>'gender', ''), gender),
      age = COALESCE((p_data->>'age')::integer, age),
      institution_code = COALESCE(NULLIF(p_data->>'institutionCode', ''), institution_code),
      profession = COALESCE(NULLIF(p_data->>'profession', ''), profession),
      education = COALESCE(NULLIF(p_data->>'education', ''), education),
      marital_status = COALESCE(NULLIF(p_data->>'maritalStatus', ''), marital_status),
      updated = now()
    WHERE id = v_participant.id
    RETURNING * INTO v_participant;
  ELSE
    INSERT INTO public.participants (
      first_name, last_name, tc_no, email, gender, age,
      institution_code, profession, education, marital_status
    ) VALUES (
      btrim(p_data->>'firstName'),
      btrim(p_data->>'lastName'),
      v_tc,
      NULLIF(btrim(p_data->>'email'), ''),
      NULLIF(p_data->>'gender', ''),
      NULLIF((p_data->>'age')::integer, NULL),
      NULLIF(p_data->>'institutionCode', ''),
      NULLIF(p_data->>'profession', ''),
      NULLIF(p_data->>'education', ''),
      NULLIF(p_data->>'maritalStatus', '')
    )
    RETURNING * INTO v_participant;
  END IF;

  SELECT * INTO v_test FROM public.test_results
  WHERE participant_id = v_participant.id
    AND status IN ('started', 'in_progress')
  ORDER BY created DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    v_session_code := api.generate_session_code();
    INSERT INTO public.test_results (
      participant_id, status, session_code, test_answers, start_time,
      total_questions, completed_questions, dont_know_count, current_index,
      test_type, test_version
    ) VALUES (
      v_participant.id, 'started', v_session_code, '{}'::jsonb, now(),
      567, 0, 0, 0, 'MMPI', '1.0'
    )
    RETURNING * INTO v_test;
  END IF;

  v_token := api.issue_participant_token(v_participant.id, v_test.id);

  -- Starting a session only returns the new/active test identifiers; the
  -- participant row itself is never exposed to anonymous callers.
  RETURN jsonb_build_object(
    'token', v_token,
    'participant', jsonb_build_object(
      'id', v_participant.id
    ),
    'test_result', jsonb_build_object(
      'id', v_test.id,
      'status', v_test.status,
      'session_code', v_test.session_code,
      'test_answers', v_test.test_answers,
      'current_index', v_test.current_index,
      'dont_know_count', v_test.dont_know_count,
      'start_time', v_test.start_time
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION api.participant_resume(p_tc_no text, p_session_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_participant public.participants%ROWTYPE;
  v_test public.test_results%ROWTYPE;
  v_token text;
BEGIN
  IF p_tc_no IS NULL OR p_tc_no !~ '^[0-9]{11}$' THEN
    RAISE EXCEPTION 'Invalid TC number';
  END IF;
  IF p_session_code IS NULL OR length(btrim(p_session_code)) <> 11 THEN
    RAISE EXCEPTION 'Invalid session code';
  END IF;

  SELECT * INTO v_participant FROM public.participants WHERE tc_no = p_tc_no LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session not found';
  END IF;

  SELECT * INTO v_test FROM public.test_results
  WHERE participant_id = v_participant.id
    AND session_code = upper(btrim(p_session_code))
    AND status IN ('started', 'in_progress')
  ORDER BY created DESC
  LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session not found';
  END IF;

  v_token := api.issue_participant_token(v_participant.id, v_test.id);

  RETURN jsonb_build_object(
    'token', v_token,
    'participant', jsonb_build_object(
      'id', v_participant.id,
      'first_name', v_participant.first_name,
      'last_name', v_participant.last_name,
      'tc_no', v_participant.tc_no,
      'email', v_participant.email,
      'gender', v_participant.gender,
      'age', v_participant.age,
      'institution_code', v_participant.institution_code,
      'profession', v_participant.profession,
      'education', v_participant.education,
      'marital_status', v_participant.marital_status
    ),
    'test_result', jsonb_build_object(
      'id', v_test.id,
      'status', v_test.status,
      'session_code', v_test.session_code,
      'test_answers', v_test.test_answers,
      'current_index', v_test.current_index,
      'dont_know_count', v_test.dont_know_count,
      'start_time', v_test.start_time
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION api.participant_save(p_token text, p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_claims jsonb;
  v_participant_id uuid;
  v_test_result_id uuid;
  v_test public.test_results%ROWTYPE;
  v_status text;
BEGIN
  v_claims := api.verify_participant_token(p_token);
  v_participant_id := (v_claims->>'participant_id')::uuid;
  v_test_result_id := (v_claims->>'test_result_id')::uuid;
  IF p_data IS NULL THEN
    RAISE EXCEPTION 'Data is required';
  END IF;

  SELECT * INTO v_test FROM public.test_results
  WHERE id = v_test_result_id AND participant_id = v_participant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;
  IF v_test.status = 'completed' THEN
    RAISE EXCEPTION 'Test already completed' USING ERRCODE = 'PT409';
  END IF;

  v_status := CASE WHEN p_data->>'status' = 'completed' THEN 'completed' ELSE 'in_progress' END;

  UPDATE public.test_results SET
    test_answers = COALESCE(p_data->'test_answers', test_answers),
    start_time = COALESCE((p_data->>'start_time')::timestamptz, start_time),
    end_time = CASE WHEN v_status = 'completed'
                    THEN COALESCE((p_data->>'end_time')::timestamptz, now())
                    ELSE end_time END,
    dont_know_count = COALESCE((p_data->>'dont_know_count')::integer, dont_know_count),
    completed_questions = COALESCE((p_data->>'completed_questions')::integer, completed_questions),
    total_questions = COALESCE((p_data->>'total_questions')::integer, total_questions),
    current_index = COALESCE((p_data->>'current_index')::integer, current_index),
    status = v_status,
    updated = now()
  WHERE id = v_test_result_id
  RETURNING * INTO v_test;

  RETURN jsonb_build_object(
    'id', v_test.id,
    'status', v_test.status,
    'session_code', v_test.session_code
  );
END;
$$;

CREATE OR REPLACE FUNCTION api.participant_update(p_token text, p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_claims jsonb;
  v_participant_id uuid;
  v_test_result_id uuid;
  v_test_status text;
  v_participant public.participants%ROWTYPE;
BEGIN
  v_claims := api.verify_participant_token(p_token);
  v_participant_id := (v_claims->>'participant_id')::uuid;
  v_test_result_id := (v_claims->>'test_result_id')::uuid;
  IF p_data IS NULL THEN
    RAISE EXCEPTION 'Data is required';
  END IF;

  SELECT status INTO v_test_status
  FROM public.test_results
  WHERE id = v_test_result_id AND participant_id = v_participant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;
  IF v_test_status = 'completed' THEN
    RAISE EXCEPTION 'Test already completed' USING ERRCODE = 'PT409';
  END IF;

  UPDATE public.participants SET
    first_name = COALESCE(NULLIF(btrim(p_data->>'firstName'), ''), first_name),
    last_name = COALESCE(NULLIF(btrim(p_data->>'lastName'), ''), last_name),
    email = COALESCE(NULLIF(btrim(p_data->>'email'), ''), email),
    gender = COALESCE(NULLIF(p_data->>'gender', ''), gender),
    age = COALESCE((p_data->>'age')::integer, age),
    institution_code = COALESCE(NULLIF(p_data->>'institutionCode', ''), institution_code),
    profession = COALESCE(NULLIF(p_data->>'profession', ''), profession),
    education = COALESCE(NULLIF(p_data->>'education', ''), education),
    marital_status = COALESCE(NULLIF(p_data->>'maritalStatus', ''), marital_status),
    updated = now()
  WHERE id = v_participant_id
  RETURNING * INTO v_participant;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'id', v_participant.id,
    'first_name', v_participant.first_name,
    'last_name', v_participant.last_name,
    'email', v_participant.email,
    'gender', v_participant.gender,
    'age', v_participant.age,
    'institution_code', v_participant.institution_code,
    'profession', v_participant.profession,
    'education', v_participant.education,
    'marital_status', v_participant.marital_status
  );
END;
$$;

-- ============================================================
-- 8. User management RPCs (admin only, bcrypt cost 12)
-- ============================================================
CREATE OR REPLACE FUNCTION public.create_user(name text, email text, password text, role text DEFAULT 'psychologist')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  user_record public.users%ROWTYPE;
  v_email text;
BEGIN
  PERFORM api.require_admin();
  v_email := lower(btrim(COALESCE(create_user.email, '')));
  IF v_email = '' OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'Valid email is required';
  END IF;
  IF create_user.password IS NULL OR length(create_user.password) < 6 THEN
    RAISE EXCEPTION 'Password must be at least 6 characters';
  END IF;
  IF create_user.role NOT IN ('admin', 'psychologist') THEN
    RAISE EXCEPTION 'Invalid role';
  END IF;

  INSERT INTO public.users (name, email, password_hash, role)
  VALUES (
    NULLIF(btrim(create_user.name), ''),
    v_email,
    crypt(create_user.password, gen_salt('bf', 12)),
    create_user.role
  )
  RETURNING * INTO user_record;

  RETURN jsonb_build_object(
    'id', user_record.id,
    'name', user_record.name,
    'email', user_record.email,
    'role', user_record.role,
    'is_active', user_record.is_active
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_user(
    user_id uuid,
    name text DEFAULT NULL,
    email text DEFAULT NULL,
    role text DEFAULT NULL,
    password text DEFAULT NULL,
    is_active boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  user_record public.users%ROWTYPE;
  v_old public.users%ROWTYPE;
BEGIN
  PERFORM api.require_admin();

  SELECT * INTO v_old FROM public.users WHERE id = update_user.user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found';
  END IF;

  IF update_user.role IS NOT NULL AND update_user.role NOT IN ('admin', 'psychologist') THEN
    RAISE EXCEPTION 'Invalid role';
  END IF;
  IF update_user.password IS NOT NULL AND length(update_user.password) < 6 THEN
    RAISE EXCEPTION 'Password must be at least 6 characters';
  END IF;

  UPDATE public.users SET
    name = COALESCE(update_user.name, users.name),
    email = COALESCE(NULLIF(lower(btrim(update_user.email)), ''), users.email),
    role = COALESCE(update_user.role, users.role),
    password_hash = CASE WHEN update_user.password IS NOT NULL
                         THEN crypt(update_user.password, gen_salt('bf', 12))
                         ELSE users.password_hash END,
    is_active = COALESCE(update_user.is_active, users.is_active),
    token_version = users.token_version + CASE
      WHEN update_user.password IS NOT NULL
        OR (update_user.role IS NOT NULL AND update_user.role IS DISTINCT FROM v_old.role)
        OR (update_user.is_active IS NOT NULL AND update_user.is_active IS DISTINCT FROM v_old.is_active)
      THEN 1 ELSE 0 END,
    updated = NOW()
  WHERE id = update_user.user_id
  RETURNING * INTO user_record;

  RETURN jsonb_build_object(
    'id', user_record.id,
    'name', user_record.name,
    'email', user_record.email,
    'role', user_record.role,
    'is_active', user_record.is_active,
    'token_version', user_record.token_version
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_user(user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  claims jsonb;
  v_self uuid;
BEGIN
  PERFORM api.require_admin();
  claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
  v_self := NULLIF(claims->>'user_id', '')::uuid;
  IF v_self = delete_user.user_id THEN
    RAISE EXCEPTION 'You cannot delete your own account';
  END IF;
  DELETE FROM public.users WHERE id = delete_user.user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found';
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_user_tokens(user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_version integer;
BEGIN
  PERFORM api.require_admin();
  UPDATE public.users
  SET token_version = token_version + 1, updated = now()
  WHERE id = revoke_user_tokens.user_id
  RETURNING token_version INTO v_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found';
  END IF;
  RETURN jsonb_build_object('ok', true, 'token_version', v_version);
END;
$$;

-- ============================================================
-- 9. Legacy public-schema wrappers (default schema for PostgREST RPC)
-- ============================================================
CREATE OR REPLACE FUNCTION public.login(email text, password text)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT api.login($1, $2);
$$;

CREATE OR REPLACE FUNCTION public.me()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT api.me();
$$;

CREATE OR REPLACE FUNCTION public.participant_precheck(p_tc_no text)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT api.participant_precheck($1);
$$;

CREATE OR REPLACE FUNCTION public.participant_start(p_data jsonb)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT api.participant_start($1);
$$;

CREATE OR REPLACE FUNCTION public.participant_resume(p_tc_no text, p_session_code text)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT api.participant_resume($1, $2);
$$;

CREATE OR REPLACE FUNCTION public.participant_save(p_token text, p_data jsonb)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT api.participant_save($1, $2);
$$;

CREATE OR REPLACE FUNCTION public.participant_update(p_token text, p_data jsonb)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT api.participant_update($1, $2);
$$;

-- ============================================================
-- 10. Function privileges
-- ============================================================
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA api FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;

REVOKE ALL ON FUNCTION public.login(text, text) FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
REVOKE ALL ON FUNCTION public.me() FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
REVOKE ALL ON FUNCTION public.create_user(text, text, text, text) FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
REVOKE ALL ON FUNCTION public.update_user(uuid, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
REVOKE ALL ON FUNCTION public.delete_user(uuid) FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
REVOKE ALL ON FUNCTION public.revoke_user_tokens(uuid) FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
REVOKE ALL ON FUNCTION public.participant_precheck(text) FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
REVOKE ALL ON FUNCTION public.participant_start(jsonb) FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
REVOKE ALL ON FUNCTION public.participant_resume(text, text) FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
REVOKE ALL ON FUNCTION public.participant_save(text, jsonb) FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
REVOKE ALL ON FUNCTION public.participant_update(text, jsonb) FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;

GRANT USAGE ON SCHEMA api TO anon, app_admin, app_psychologist;
GRANT USAGE ON SCHEMA public TO anon, app_admin, app_psychologist;

GRANT EXECUTE ON FUNCTION public.login(text, text) TO anon;
GRANT EXECUTE ON FUNCTION public.participant_precheck(text) TO anon, app_admin, app_psychologist;
GRANT EXECUTE ON FUNCTION public.participant_start(jsonb) TO anon, app_admin, app_psychologist;
GRANT EXECUTE ON FUNCTION public.participant_resume(text, text) TO anon, app_admin, app_psychologist;
GRANT EXECUTE ON FUNCTION public.participant_save(text, jsonb) TO anon, app_admin, app_psychologist;
GRANT EXECUTE ON FUNCTION public.participant_update(text, jsonb) TO anon, app_admin, app_psychologist;
GRANT EXECUTE ON FUNCTION public.me() TO app_admin, app_psychologist;
GRANT EXECUTE ON FUNCTION public.create_user(text, text, text, text) TO app_admin;
GRANT EXECUTE ON FUNCTION public.update_user(uuid, text, text, text, text, boolean) TO app_admin;
GRANT EXECUTE ON FUNCTION public.delete_user(uuid) TO app_admin;
GRANT EXECUTE ON FUNCTION public.revoke_user_tokens(uuid) TO app_admin;

-- Pre-request hook: PostgREST runs as the authenticator user, grant for safety.
GRANT EXECUTE ON FUNCTION api.check_token_version() TO anon, authenticated, app_admin, app_psychologist;

-- reset_password (defined in 16_email_flows.sql) is anonymous and must stay callable.
DO $$
BEGIN
  IF to_regprocedure('public.reset_password(text,text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.reset_password(text, text) FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
    GRANT EXECUTE ON FUNCTION public.reset_password(text, text) TO anon;
  END IF;
END
$$;

-- ============================================================
-- 11. Revoke broad legacy privileges and default privileges
-- ============================================================
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated, app_admin, app_psychologist;
REVOKE ALL ON SCHEMA public FROM authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
-- New sequences created by later migrations remain usable by the admin role.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_admin;

-- ============================================================
-- 12. Least-privilege table grants
-- ============================================================
DO $$
DECLARE
  t text;
  public_tables text[] := ARRAY[
    'questions', 'kvkk', 'page_content', 'psychologists',
    'genders', 'professions', 'education_levels', 'marital_statuses', 'institutions'
  ];
  admin_tables text[] := ARRAY[
    'participants', 'test_results', 'reports', 'questions', 'question_category',
    'scoring_keys', 't_score_norms', 't_score_params', 'mmpi_interpretations',
    'page_content', 'kvkk', 'task_definitions', 'settings', 'page_permissions',
    'psychologists', 'genders', 'professions', 'education_levels',
    'marital_statuses', 'institutions', 'files'
  ];
  psych_select_tables text[] := ARRAY[
    'participants', 'test_results', 'reports',
    'questions', 'question_category', 'scoring_keys', 't_score_norms',
    't_score_params', 'mmpi_interpretations', 'page_content', 'kvkk',
    'task_definitions', 'page_permissions', 'psychologists', 'settings',
    'genders', 'professions', 'education_levels', 'marital_statuses',
    'institutions', 'files'
  ];
  psych_write_tables text[] := ARRAY[
    'participants', 'test_results', 'reports',
    'questions', 'task_definitions', 'page_content', 'psychologists'
  ];
BEGIN
  FOREACH t IN ARRAY public_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON public.%I TO anon', t);
    END IF;
  END LOOP;

  FOREACH t IN ARRAY admin_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO app_admin', t);
    END IF;
  END LOOP;

  IF to_regclass('public.users_admin_view') IS NOT NULL THEN
    REVOKE ALL ON public.users_admin_view FROM PUBLIC, anon, authenticated, app_psychologist;
    GRANT SELECT ON public.users_admin_view TO app_admin;
  END IF;

  FOREACH t IN ARRAY psych_select_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON public.%I TO app_psychologist', t);
    END IF;
  END LOOP;

  FOREACH t IN ARRAY psych_write_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('GRANT INSERT, UPDATE ON public.%I TO app_psychologist', t);
    END IF;
  END LOOP;

  -- Serial sequences: admin may insert into every admin-managed table;
  -- psychologist only the serial-based tables they can write to.
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_admin;
  FOR t IN SELECT c.relname
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'S'
             AND c.relname IN ('psychologists_id_seq', 'page_content_id_seq', 'settings_id_seq')
  LOOP
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO app_psychologist', t);
  END LOOP;

  -- settings is shared via RLS: psychologist can edit non-admin keys.
  IF to_regclass('public.settings') IS NOT NULL THEN
    GRANT INSERT, UPDATE, DELETE ON public.settings TO app_psychologist;
  END IF;
END
$$;

-- Internal tables stay completely private. Some are created by later
-- migrations, so only revoke when they already exist (fresh install order).
DO $$
DECLARE
  t text;
  internal_tables text[] := ARRAY[
    'password_reset_tokens', 'email_logs', 'email_job_state', 'login_attempts',
    'users', 'sessions', 'test_results_min', 'system_init'
  ];
BEGIN
  FOREACH t IN ARRAY internal_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format(
        'REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, app_admin, app_psychologist',
        t
      );
    END IF;
  END LOOP;
END
$$;

-- ============================================================
-- 13. Row level security
-- ============================================================
ALTER TABLE public.participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.test_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS participants_admin_all ON public.participants;
DROP POLICY IF EXISTS participants_psych_all ON public.participants;
CREATE POLICY participants_admin_all ON public.participants
  FOR ALL TO app_admin USING (true) WITH CHECK (true);
CREATE POLICY participants_psych_all ON public.participants
  FOR ALL TO app_psychologist USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS test_results_admin_all ON public.test_results;
DROP POLICY IF EXISTS test_results_psych_all ON public.test_results;
CREATE POLICY test_results_admin_all ON public.test_results
  FOR ALL TO app_admin USING (true) WITH CHECK (true);
CREATE POLICY test_results_psych_all ON public.test_results
  FOR ALL TO app_psychologist USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS reports_admin_all ON public.reports;
DROP POLICY IF EXISTS reports_psych_all ON public.reports;
CREATE POLICY reports_admin_all ON public.reports
  FOR ALL TO app_admin USING (true) WITH CHECK (true);
CREATE POLICY reports_psych_all ON public.reports
  FOR ALL TO app_psychologist USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS settings_admin_all ON public.settings;
DROP POLICY IF EXISTS settings_psych_select ON public.settings;
DROP POLICY IF EXISTS settings_psych_insert ON public.settings;
DROP POLICY IF EXISTS settings_psych_update ON public.settings;
DROP POLICY IF EXISTS settings_psych_delete ON public.settings;
CREATE POLICY settings_admin_all ON public.settings
  FOR ALL TO app_admin USING (true) WITH CHECK (true);
CREATE POLICY settings_psych_select ON public.settings
  FOR SELECT TO app_psychologist USING (true);
CREATE POLICY settings_psych_insert ON public.settings
  FOR INSERT TO app_psychologist
  WITH CHECK (setting_key NOT IN ('email_notifications', 'notification_email', 'daily_report', 'daily_report_time', 'contact_info'));
CREATE POLICY settings_psych_update ON public.settings
  FOR UPDATE TO app_psychologist
  USING (setting_key NOT IN ('email_notifications', 'notification_email', 'daily_report', 'daily_report_time', 'contact_info'))
  WITH CHECK (setting_key NOT IN ('email_notifications', 'notification_email', 'daily_report', 'daily_report_time', 'contact_info'));
CREATE POLICY settings_psych_delete ON public.settings
  FOR DELETE TO app_psychologist
  USING (setting_key NOT IN ('email_notifications', 'notification_email', 'daily_report', 'daily_report_time', 'contact_info'));

-- ============================================================
-- 14. Reload PostgREST schema cache
-- ============================================================
NOTIFY pgrst, 'reload schema';
