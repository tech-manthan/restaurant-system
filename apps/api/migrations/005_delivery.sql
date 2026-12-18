-- Delivery-platform sync: Swiggy / Zomato orders land as ordinary orders with source 'delivery'.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_source_check;
ALTER TABLE orders ADD CONSTRAINT orders_source_check CHECK (source IN ('qr','pos','delivery'));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_order_type_check;
ALTER TABLE orders ADD CONSTRAINT orders_order_type_check CHECK (order_type IN ('dine_in','takeaway','delivery'));
ALTER TABLE orders ADD COLUMN delivery_platform text CHECK (delivery_platform IN ('swiggy','zomato'));
ALTER TABLE orders ADD COLUMN external_order_id text;
ALTER TABLE orders ADD COLUMN delivery_status text;
ALTER TABLE orders ADD COLUMN delivery_meta jsonb NOT NULL DEFAULT '{}'::jsonb;
-- one Parosa order per platform order, however many times the platform retries the webhook
CREATE UNIQUE INDEX orders_external_uq ON orders (tenant_id, delivery_platform, external_order_id) WHERE external_order_id IS NOT NULL;

CREATE TABLE delivery_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('swiggy','zomato')),
  external_store_id text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  auto_accept boolean NOT NULL DEFAULT false,
  -- AES-GCM encrypted with APP_SECRET; never returned by the API
  webhook_secret_enc text NOT NULL,
  api_token_enc text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, platform),
  UNIQUE (platform, external_store_id)
);

CREATE TABLE delivery_item_map (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  platform text NOT NULL,
  external_item_id text NOT NULL,
  menu_item_id uuid REFERENCES menu_items(id) ON DELETE CASCADE,
  last_name text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, platform, external_item_id)
);

CREATE TABLE delivery_events (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  platform text NOT NULL,
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  direction text NOT NULL CHECK (direction IN ('in','out')),
  kind text NOT NULL,
  ok boolean NOT NULL,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON delivery_events (tenant_id, created_at DESC);
