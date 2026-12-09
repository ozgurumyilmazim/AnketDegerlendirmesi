-- ============================================================
-- PostgREST Setup for MMPI Test System
-- Run after 01_schema.sql
-- Creates database roles, api schema, login function, grants
-- ============================================================

-- Requires pgcrypto (loaded in 00_create_anon.sql)
-- Requires PostgREST configured with jwt-secret matching app.jwt_secret

-- ============================================================
-- 1. Create database roles for PostgREST
-- ============================================================
-- anon: unauthenticated requests (can only call api.login)
-- authenticated: logged-in users (can CRUD all tables)

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOINHERIT;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOINHERIT;
  END IF;
END
$$;

-- ============================================================
-- 2. Create api schema for RPC functions
-- ============================================================
CREATE SCHEMA IF NOT EXISTS api;

-- ============================================================
-- 3. Helper: URL-safe base64 encoding (JWT spec)
-- ============================================================
CREATE OR REPLACE FUNCTION api.url_b64(data bytea)
RETURNS text AS $$
BEGIN
  RETURN replace(replace(replace(replace(encode(data, 'base64'), E'\n', ''), '+', '-'), '/', '_'), '=', '');
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- ============================================================
-- 4. JWT signing function (uses pgcrypto hmac without pgjwt)
-- ============================================================
CREATE OR REPLACE FUNCTION api.sign_jwt(payload jsonb, secret text)
RETURNS text AS $$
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
$$ LANGUAGE plpgsql IMMUTABLE;

-- ============================================================
-- 5. Login function — verifies credentials, returns JWT
-- ============================================================
-- Called by frontend: POST /rpc/login { "email": "...", "password": "..." }
-- Returns a JWT string on success, throws error on failure
CREATE OR REPLACE FUNCTION api.login(email text, password text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  user_record public.users%ROWTYPE;
  token text;
  jwt_secret text;
  payload jsonb;
BEGIN
  -- Find user
  SELECT * INTO user_record FROM public.users
    WHERE users.email = login.email AND users.is_active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid email or password';
  END IF;

  -- Verify password (bcrypt hash)
  IF user_record.password_hash != crypt(password, user_record.password_hash) THEN
    RAISE EXCEPTION 'Invalid email or password';
  END IF;

  -- Read JWT secret set by PostgREST db-pre-request
  BEGIN
    jwt_secret := current_setting('app.jwt_secret');
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'JWT secret not configured';
  END;

  -- Build JWT payload
  payload := jsonb_build_object(
    'role', 'authenticated',
    'user_id', user_record.id,
    'email', user_record.email,
    'name', user_record.name,
    'role_name', user_record.role,
    'exp', extract(epoch from now() + interval '24 hours')::bigint
  );

  -- Sign and return token
  token := api.sign_jwt(payload, jwt_secret);

  -- Update last login timestamp
  UPDATE public.users SET last_login = NOW() WHERE id = user_record.id;

  RETURN token;
END;
$$;

-- ============================================================
-- 6. Helper to get current user from JWT claims
-- ============================================================
-- Called by frontend: GET /rpc/me (with Bearer token)
-- Returns current user info from the JWT claims set by PostgREST
CREATE OR REPLACE FUNCTION api.me()
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    'id', current_setting('request.jwt.claims', true)::jsonb ->> 'user_id',
    'email', current_setting('request.jwt.claims', true)::jsonb ->> 'email',
    'name', current_setting('request.jwt.claims', true)::jsonb ->> 'name',
    'role', current_setting('request.jwt.claims', true)::jsonb ->> 'role_name'
  );
$$;

-- ============================================================
-- 6b. public-schema wrappers for legacy RPC endpoints
-- ============================================================
-- `db-schemas` lists public first, so /rpc/login and /rpc/me resolve in the
-- public schema unless the client sends Content-Profile/Accept-Profile: api.
-- Keep the original api.* functions and add thin wrappers so existing clients
-- (and plain curl calls) keep working.
CREATE OR REPLACE FUNCTION public.login(email text, password text)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
AS $$
  SELECT api.login($1, $2);
$$;

GRANT EXECUTE ON FUNCTION public.login(text, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.me()
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  SELECT api.me();
$$;

GRANT EXECUTE ON FUNCTION public.me() TO anon, authenticated;

-- ============================================================
-- 7. Create user function — hashes password, inserts into users
-- ============================================================
-- Called by admin panel: POST /rpc/create_user
-- Body: { "name": "...", "email": "...", "password": "...", "role": "admin"|"psychologist" }
-- Returns the created user (without password_hash)
-- Remove old api-schema version if it exists
DROP FUNCTION IF EXISTS api.create_user(text, text, text, text);

CREATE OR REPLACE FUNCTION public.create_user(name text, email text, password text, role text DEFAULT 'psychologist')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  user_record public.users%ROWTYPE;
BEGIN
  INSERT INTO public.users (name, email, password_hash, role)
  VALUES (create_user.name, create_user.email, crypt(create_user.password, gen_salt('bf')), create_user.role)
  RETURNING * INTO user_record;

  RETURN jsonb_build_object(
    'id', user_record.id,
    'name', user_record.name,
    'email', user_record.email,
    'role', user_record.role
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_user(text, text, text, text) TO authenticated;

-- ============================================================
-- 8. Update user function — updates name, email, role, password, is_active
-- ============================================================
-- Called by admin panel: POST /rpc/update_user
-- Body: { "user_id": "...", "name": "...", "email": "...", "role": "...", "password": "...", "is_active": true|false }
-- All fields except user_id are optional (only provided fields are updated)
-- Returns the updated user (without password_hash)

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
AS $$
DECLARE
  user_record public.users%ROWTYPE;
BEGIN
  UPDATE public.users SET
    name = COALESCE(update_user.name, public.users.name),
    email = COALESCE(update_user.email, public.users.email),
    role = COALESCE(update_user.role, public.users.role),
    password_hash = CASE WHEN update_user.password IS NOT NULL THEN crypt(update_user.password, gen_salt('bf')) ELSE public.users.password_hash END,
    is_active = COALESCE(update_user.is_active, public.users.is_active),
    updated = NOW()
  WHERE id = update_user.user_id
  RETURNING * INTO user_record;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found';
  END IF;

  RETURN jsonb_build_object(
    'id', user_record.id,
    'name', user_record.name,
    'email', user_record.email,
    'role', user_record.role,
    'is_active', user_record.is_active
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.update_user(uuid, text, text, text, text, boolean) TO authenticated;

-- ============================================================
-- 9. Pre-request function: set JWT secret for api.login()
-- ============================================================
-- PostgREST calls this before every request (via db-pre-request config).
-- It makes the JWT signing secret available to api.login() via
-- the custom GUC app.jwt_secret.
--
-- The secret MUST match PostgREST's jwt-secret config.
-- In production, setup-database.sh overrides this with the .env value.
CREATE OR REPLACE FUNCTION api.set_jwt_secret()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  PERFORM set_config('app.jwt_secret', 'super-secret-jwt-key-change-this-in-production', true);
END;
$$;

-- ============================================================
-- 10. Grants for the anon role
-- ============================================================
GRANT USAGE ON SCHEMA api TO anon;
GRANT EXECUTE ON FUNCTION api.login(text, text) TO anon;

-- ============================================================
-- 10b. Grants for the anon role on public schema
--      Needed for participant-facing front-end (personal-info, test pages)
-- ============================================================
GRANT USAGE ON SCHEMA public TO anon;
GRANT SELECT, INSERT, UPDATE ON public.participants TO anon;
GRANT SELECT, INSERT, UPDATE ON public.test_results TO anon;
GRANT SELECT ON public.questions TO anon;
GRANT SELECT ON public.reports TO anon;
GRANT SELECT ON public.kvkk TO anon;
GRANT SELECT ON public.test_results_min TO anon;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO anon;

-- Grants for reference tables (created by 10_personal_info_references.sql)
-- Use DO blocks to avoid errors if tables don't exist yet
DO $$ BEGIN
    GRANT SELECT ON public.genders TO anon;
    GRANT SELECT ON public.professions TO anon;
    GRANT SELECT ON public.education_levels TO anon;
    GRANT SELECT ON public.marital_statuses TO anon;
    GRANT SELECT ON public.institutions TO anon;
EXCEPTION WHEN undefined_table THEN
    RAISE NOTICE 'Reference tables not yet created, skipping grants';
END $$;

-- Grants for content tables read by anonymous visitors (home page, about,
-- privacy, usage, psychologists). These are needed after a dump restore with
-- --no-privileges, which drops the GRANTs from 01_schema/06/13.
DO $$
DECLARE
    table_name text;
BEGIN
    FOREACH table_name IN ARRAY ARRAY['page_content', 'psychologists']::text[]
    LOOP
        IF to_regclass('public.' || table_name) IS NOT NULL THEN
            EXECUTE format('GRANT SELECT ON public.%I TO anon', table_name);
        END IF;
    END LOOP;
END
$$;

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO anon;

-- ============================================================
-- 11. Grants for the authenticated role
-- ============================================================
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO authenticated;

GRANT USAGE ON SCHEMA api TO authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA api TO authenticated;

-- ============================================================
-- 12. Grant public.users select to anon (so login function can read)
-- ============================================================
-- The login function is SECURITY DEFINER (runs as owner), so it can
-- read public.users even without explicit grant to anon.
-- No additional grant needed.

-- ============================================================
-- Done. Start PostgREST:
--   postgrest postgrest.conf
-- ============================================================
