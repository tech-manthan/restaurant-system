-- Restaurant system: core schema. Every business row carries tenant_id (one tenant = one restaurant).
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  plan text NOT NULL DEFAULT 'starter',
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  modules jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- encrypted per-tenant secrets (payment keys), never returned by the API
  secrets jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email text NOT NULL,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner','manager','cashier','kitchen','waiter')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, email)
);

CREATE TABLE counters (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  value bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, name)
);

CREATE TABLE dining_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  label text NOT NULL,
  seats int NOT NULL DEFAULT 4,
  qr_token text NOT NULL UNIQUE,
  is_active boolean NOT NULL DEFAULT true,
  sort int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, label)
);

CREATE TABLE menu_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  sort int NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON menu_categories (tenant_id, sort);

CREATE TABLE menu_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  category_id uuid REFERENCES menu_categories(id) ON DELETE SET NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  price_paise int NOT NULL CHECK (price_paise >= 0),
  tax_rate_bp int CHECK (tax_rate_bp BETWEEN 0 AND 2800),
  is_veg boolean NOT NULL DEFAULT true,
  is_available boolean NOT NULL DEFAULT true,
  image_url text NOT NULL DEFAULT '',
  sort int NOT NULL DEFAULT 0,
  addons jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON menu_items (tenant_id, category_id, sort);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  number bigint NOT NULL,
  table_id uuid REFERENCES dining_tables(id) ON DELETE SET NULL,
  table_label text,
  source text NOT NULL CHECK (source IN ('qr','pos')),
  order_type text NOT NULL DEFAULT 'dine_in' CHECK (order_type IN ('dine_in','takeaway')),
  status text NOT NULL DEFAULT 'placed'
    CHECK (status IN ('placed','accepted','preparing','ready','served','completed','cancelled')),
  payment_status text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','pending','paid','refunded')),
  payment_method text,
  customer_name text,
  customer_phone text,
  notes text,
  subtotal_paise int NOT NULL,
  tax_paise int NOT NULL,
  round_off_paise int NOT NULL DEFAULT 0,
  total_paise int NOT NULL,
  -- random token so a guest can follow their own order without logging in
  public_token text NOT NULL UNIQUE,
  -- false while an order waits for required online prepayment; the kitchen only sees visible orders
  kitchen_visible boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number)
);
CREATE INDEX ON orders (tenant_id, created_at DESC);
CREATE INDEX ON orders (tenant_id, status);

CREATE TABLE order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id uuid REFERENCES menu_items(id) ON DELETE SET NULL,
  name text NOT NULL,
  addons jsonb NOT NULL DEFAULT '[]'::jsonb,
  unit_price_paise int NOT NULL,
  qty int NOT NULL CHECK (qty > 0),
  tax_rate_bp int NOT NULL,
  taxable_paise int NOT NULL,
  tax_paise int NOT NULL,
  total_paise int NOT NULL,
  is_veg boolean NOT NULL DEFAULT true,
  notes text
);
CREATE INDEX ON order_items (order_id);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('razorpay','mock','counter')),
  method text NOT NULL,
  amount_paise int NOT NULL,
  status text NOT NULL CHECK (status IN ('created','captured','failed')),
  provider_order_id text UNIQUE,
  provider_payment_id text UNIQUE,
  recorded_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON payments (order_id);

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id uuid NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  invoice_no text NOT NULL,
  -- frozen copy of seller, buyer, lines and tax at the time of issue
  data jsonb NOT NULL,
  total_paise int NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, seq),
  UNIQUE (tenant_id, invoice_no)
);
