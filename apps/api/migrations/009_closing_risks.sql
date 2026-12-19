-- Loyalty: a guest's phone number is checked with a one-time text code before points can be used.
ALTER TABLE customers ADD COLUMN phone_verified_at timestamptz;
-- points earned on a number nobody has checked yet; they join the balance once it is checked
ALTER TABLE customers ADD COLUMN pending_points int NOT NULL DEFAULT 0;

CREATE TABLE loyalty_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  phone text NOT NULL,
  code_hash text NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX loyalty_codes_phone ON loyalty_codes (tenant_id, phone, created_at DESC);

-- Offline billing: passes the server gives a POS device each time it is online.
CREATE TABLE offline_passes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  device_id text NOT NULL,
  user_id uuid NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX offline_passes_device ON offline_passes (tenant_id, device_id, issued_at);

-- the last bill number each device has sent, to spot missing or reused numbers
CREATE TABLE offline_devices (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  device_id text NOT NULL,
  last_local_number int NOT NULL DEFAULT 0,
  last_bill_at timestamptz,
  PRIMARY KEY (tenant_id, device_id)
);

ALTER TABLE orders ADD COLUMN offline_review text CHECK (offline_review IN ('pending', 'approved', 'rejected'));
CREATE INDEX orders_offline_review ON orders (tenant_id) WHERE offline_review = 'pending';

-- Self-host: this install's id and its latest lease from the Parosa licence server.
CREATE TABLE install_meta (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Licence server (only on the server Parosa runs to sell licences).
CREATE TABLE licence_activations (
  licence_id text NOT NULL,
  instance_id text NOT NULL,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  tenant_count int NOT NULL DEFAULT 0,
  PRIMARY KEY (licence_id, instance_id)
);
CREATE TABLE licence_revocations (
  licence_id text PRIMARY KEY,
  reason text NOT NULL DEFAULT '',
  revoked_at timestamptz NOT NULL DEFAULT now()
);
