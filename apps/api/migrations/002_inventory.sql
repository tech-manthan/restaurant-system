-- Inventory: stock items, every stock movement, recipes that link dishes to stock,
-- suppliers and purchase orders. Quantities are numeric(14,3) in the item's own unit.

CREATE TABLE stock_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  unit text NOT NULL CHECK (unit IN ('kg','g','l','ml','pcs','pack','box','dozen')),
  sku text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT '',
  quantity numeric(14,3) NOT NULL DEFAULT 0,
  low_stock_level numeric(14,3) NOT NULL DEFAULT 0,
  -- weighted average cost of one unit, in paise
  avg_cost_paise int NOT NULL DEFAULT 0 CHECK (avg_cost_paise >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  stock_item_id uuid NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  change numeric(14,3) NOT NULL,
  balance_after numeric(14,3) NOT NULL,
  kind text NOT NULL CHECK (kind IN ('purchase','sale','sale_reversal','wastage','adjustment','count','opening')),
  reason text NOT NULL DEFAULT '',
  unit_cost_paise int,
  ref_type text,
  ref_id uuid,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON stock_movements (tenant_id, stock_item_id, created_at DESC);
CREATE INDEX ON stock_movements (tenant_id, created_at DESC);

CREATE TABLE recipe_lines (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  menu_item_id uuid NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  stock_item_id uuid NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  qty numeric(14,3) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (menu_item_id, stock_item_id)
);
CREATE INDEX ON recipe_lines (tenant_id, stock_item_id);

CREATE TABLE suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  contact_name text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  gstin text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  number bigint NOT NULL,
  supplier_id uuid NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ordered','partial','received','cancelled')),
  expected_on date,
  notes text NOT NULL DEFAULT '',
  total_paise bigint NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number)
);
CREATE INDEX ON purchase_orders (tenant_id, created_at DESC);

CREATE TABLE purchase_order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  po_id uuid NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  stock_item_id uuid NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
  qty_ordered numeric(14,3) NOT NULL CHECK (qty_ordered > 0),
  qty_received numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_received >= 0),
  unit_cost_paise int NOT NULL CHECK (unit_cost_paise >= 0)
);
CREATE INDEX ON purchase_order_lines (po_id);

-- set once an order's recipe ingredients have been taken out of stock
ALTER TABLE orders ADD COLUMN stock_deducted boolean NOT NULL DEFAULT false;
