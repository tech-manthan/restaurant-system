-- Security pass: logins can be ended on the server, and a lost-password lockout per account.
-- Each login token carries the account's token_version; raising it (password change, role
-- change, switched off) ends every login made before.
ALTER TABLE users ADD COLUMN token_version int NOT NULL DEFAULT 0;

CREATE TABLE login_failures (
  tenant_slug text NOT NULL,
  email text NOT NULL,
  failed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON login_failures (tenant_slug, email, failed_at DESC);
