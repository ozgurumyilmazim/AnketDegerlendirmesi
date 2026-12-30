-- ============================================================
-- Migration 18: Security hardening baseline (P0)
-- Re-applies the idempotent hardened PostgREST/roles/RLS/RPC setup
-- from 02_postgrest_setup.sql on existing databases.
-- ============================================================

\ir 02_postgrest_setup.sql

NOTIFY pgrst, 'reload schema';
