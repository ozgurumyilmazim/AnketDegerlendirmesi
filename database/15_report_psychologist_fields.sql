-- Migration: psychologist evaluation fields on reports
--
-- The report screen saves the psychologist evaluation into dedicated columns of
-- public.reports. Databases created before these fields were introduced (for
-- example a production database set up from 01_schema.sql) do not have them,
-- so PostgREST rejects the PATCH with PGRST204:
--   column "additional_evaluation_note" of relation "reports" does not exist
--
-- This migration is idempotent: it only adds missing columns and is safe to run
-- on every deployment (see scripts/init-db.sh -> POST /execute/migrations).

ALTER TABLE public.reports
    ADD COLUMN IF NOT EXISTS psychologist_name text,
    ADD COLUMN IF NOT EXISTS evaluation_date date,
    ADD COLUMN IF NOT EXISTS participation text,
    ADD COLUMN IF NOT EXISTS validity text,
    ADD COLUMN IF NOT EXISTS additional_evaluation_note text,
    ADD COLUMN IF NOT EXISTS pdp_results jsonb,
    ADD COLUMN IF NOT EXISTS task_definitions_evaluation jsonb,
    ADD COLUMN IF NOT EXISTS evaluation_process text,
    ADD COLUMN IF NOT EXISTS measurement_process text,
    ADD COLUMN IF NOT EXISTS competency_evaluation jsonb,
    ADD COLUMN IF NOT EXISTS session_need_status text,
    ADD COLUMN IF NOT EXISTS session_explanation text,
    ADD COLUMN IF NOT EXISTS data_usage_recommendations text;

-- PostgREST caches the table schema. Without this reload (or an API container
-- restart) it keeps returning PGRST204 even after the columns exist.
NOTIFY pgrst, 'reload schema';
