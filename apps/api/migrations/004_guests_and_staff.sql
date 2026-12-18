-- Loyalty, coupons, feedback, WhatsApp bills, staff shifts, attendance and tips.

ALTER TABLE orders
  ADD COLUMN gross_paise int NOT NULL DEFAULT 0,
  ADD COLUMN discount_paise int NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  ADD COLUMN coupon_id uuid,
  ADD COLUMN loyalty_points_used int NOT NULL DEFAULT 0 CHECK (loyalty_points_used >= 0),
  ADD COLUMN customer_id uuid;
UPDATE orders o SET gross_paise = coalesce((SELECT sum(unit_price_paise * qty) FROM order_items i WHERE i.order_id = o.id), 0);
ALTER TABLE order_items ADD COLUMN discount_paise int NOT NULL DEFAULT 0 CHECK (discount_paise >= 0);

-- ---------- guests (loyalty) ----------
CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  phone text NOT NULL,
  name text NOT NULL DEFAULT '',
  points int NOT NULL DEFAULT 0 CHECK (points >= 0),
  visits int NOT NULL DEFAULT 0,
  spent_paise bigint NOT NULL DEFAULT 0,
  first_visit_at timestamptz,
  last_visit_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, phone)
);
ALTER TABLE orders ADD CONSTRAINT orders_customer_fk FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;

CREATE TABLE loyalty_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('earn','redeem','reverse_earn','reverse_redeem','adjust')),
  points int NOT NULL,
  note text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX loyalty_ledger_customer ON loyalty_ledger (customer_id, created_at DESC);
-- each order earns once
CREATE UNIQUE INDEX loyalty_ledger_one_earn ON loyalty_ledger (order_id) WHERE kind = 'earn';

-- ---------- coupons ----------
CREATE TABLE coupons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code text NOT NULL,
  description text NOT NULL DEFAULT '',
  kind text NOT NULL CHECK (kind IN ('percent','flat')),
  value int NOT NULL CHECK (value > 0),
  min_order_paise int NOT NULL DEFAULT 0,
  max_discount_paise int,
  starts_at timestamptz,
  ends_at timestamptz,
  max_uses int,
  per_guest_limit int,
  guest_can_apply boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
ALTER TABLE orders ADD CONSTRAINT orders_coupon_fk FOREIGN KEY (coupon_id) REFERENCES coupons(id) ON DELETE SET NULL;

CREATE TABLE coupon_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  coupon_id uuid NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  phone text,
  discount_paise int NOT NULL,
  status text NOT NULL DEFAULT 'applied' CHECK (status IN ('applied','used','void')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX coupon_redemptions_one_per_order ON coupon_redemptions (order_id) WHERE status <> 'void';
CREATE INDEX coupon_redemptions_coupon ON coupon_redemptions (coupon_id, status);

-- ---------- feedback ----------
CREATE TABLE feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id uuid NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  food smallint CHECK (food BETWEEN 1 AND 5),
  service smallint CHECK (service BETWEEN 1 AND 5),
  ambience smallint CHECK (ambience BETWEEN 1 AND 5),
  comment text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX feedback_tenant ON feedback (tenant_id, created_at DESC);

-- ---------- WhatsApp and other messages to guests ----------
CREATE TABLE message_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  channel text NOT NULL CHECK (channel IN ('whatsapp_link','whatsapp_cloud')),
  to_phone text NOT NULL,
  status text NOT NULL CHECK (status IN ('opened','sent','failed')),
  error text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX message_log_tenant ON message_log (tenant_id, created_at DESC);

-- ---------- shifts, attendance, tips ----------
CREATE TABLE shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shifts_range ON shifts (tenant_id, starts_at);

CREATE TABLE attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  clock_in_at timestamptz NOT NULL,
  clock_out_at timestamptz CHECK (clock_out_at IS NULL OR clock_out_at > clock_in_at),
  notes text NOT NULL DEFAULT '',
  edited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX attendance_one_open ON attendance (user_id) WHERE clock_out_at IS NULL;
CREATE INDEX attendance_range ON attendance (tenant_id, clock_in_at);

CREATE TABLE tip_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  period_from timestamptz NOT NULL,
  period_to timestamptz NOT NULL,
  total_paise int NOT NULL,
  pool text NOT NULL,
  shares jsonb NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  amount_paise int NOT NULL CHECK (amount_paise > 0),
  method text NOT NULL CHECK (method IN ('cash','card','upi')),
  note text NOT NULL DEFAULT '',
  payout_id uuid REFERENCES tip_payouts(id) ON DELETE SET NULL,
  recorded_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tips_range ON tips (tenant_id, created_at);
