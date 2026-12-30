-- When a new user is expected to be in Authentik's LDAP cache with their groups (#345).
-- Set only by the worker; NULL or a past time means ready. Enrollment waits for it.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ldap_ready_at TIMESTAMPTZ;
