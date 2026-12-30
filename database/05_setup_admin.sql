-- ============================================================
-- MMPI Admin User Setup (disabled default accounts)
-- ============================================================
-- No default password is seeded anymore (SEC-02).
-- Use scripts/set-admin-password.sh to set a bcrypt cost-12 password
-- for an existing account and activate it.
-- ============================================================

UPDATE public.users
SET is_active = false,
    token_version = token_version + 1,
    updated = now()
WHERE email = 'admin@psikolog.com'
  AND left(password_hash, 9) IN ('!disabled', '$2a$06$Wq');
