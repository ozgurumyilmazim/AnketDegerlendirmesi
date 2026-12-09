-- 00_create_anon.sql
-- Ensure pgcrypto and the PostgREST roles exist.
--
-- This script must be safe to run both on a fresh database and on a database
-- that was restored from a dump. pg_dump/pg_restore do not recreate cluster
-- roles, so a restored database can have all tables but no anon/authenticated
-- roles. PostgREST then fails every anonymous request with
--   role "anon" does not exist
-- Creating the roles idempotently here makes /execute/00 a reliable bootstrap
-- step before 01_schema.sql runs its GRANT/OWNER statements.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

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
