-- Floor plan, call-waiter, split bills, reservations and waitlist.

ALTER TABLE dining_tables
  ADD COLUMN area text NOT NULL DEFAULT '',
  ADD COLUMN pos_x int NOT NULL DEFAULT 0 CHECK (pos_x BETWEEN 0 AND 100),
  ADD COLUMN pos_y int NOT NULL DEFAULT 0 CHECK (pos_y BETWEEN 0 AND 100),
  ADD COLUMN shape text NOT NULL DEFAULT 'square' CHECK (shape IN ('square','round','long'));

CREATE TABLE waiter_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  table_id uuid NOT NULL REFERENCES dining_tables(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('waiter','bill','water')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  acknowledged_by uuid REFERENCES users(id) ON DELETE SET NULL,
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX waiter_calls_open ON waiter_calls (tenant_id, status, created_at);
-- one live call of each kind per table
CREATE UNIQUE INDEX waiter_calls_one_live ON waiter_calls (table_id, kind) WHERE status <> 'resolved';

CREATE TABLE bill_splits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  position int NOT NULL,
  label text NOT NULL,
  amount_paise int NOT NULL CHECK (amount_paise >= 0),
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','paid')),
  payment_method text,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, position)
);
CREATE INDEX bill_splits_order ON bill_splits (tenant_id, order_id);

ALTER TABLE payments ADD COLUMN split_id uuid REFERENCES bill_splits(id) ON DELETE SET NULL;

CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  number bigint NOT NULL,
  guest_name text NOT NULL,
  phone text NOT NULL DEFAULT '',
  party_size int NOT NULL CHECK (party_size BETWEEN 1 AND 100),
  starts_at timestamptz NOT NULL,
  duration_min int NOT NULL DEFAULT 90 CHECK (duration_min BETWEEN 15 AND 600),
  table_id uuid REFERENCES dining_tables(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'booked'
    CHECK (status IN ('requested','booked','seated','completed','cancelled','no_show')),
  source text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff','online')),
  notes text NOT NULL DEFAULT '',
  public_token text NOT NULL UNIQUE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number)
);
CREATE INDEX reservations_day ON reservations (tenant_id, starts_at);

CREATE TABLE waitlist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  guest_name text NOT NULL,
  phone text NOT NULL DEFAULT '',
  party_size int NOT NULL CHECK (party_size BETWEEN 1 AND 100),
  quoted_min int NOT NULL DEFAULT 0 CHECK (quoted_min BETWEEN 0 AND 600),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','notified','seated','left')),
  table_id uuid REFERENCES dining_tables(id) ON DELETE SET NULL,
  notes text NOT NULL DEFAULT '',
  public_token text NOT NULL UNIQUE,
  notified_at timestamptz,
  seated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX waitlist_live ON waitlist (tenant_id, status, created_at);
