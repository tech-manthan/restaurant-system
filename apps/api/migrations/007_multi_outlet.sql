-- Multi-outlet: an organisation groups several restaurants (outlets) under one owner,
-- with a dashboard across them and a central menu pushed to each.
CREATE TABLE orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE tenants ADD COLUMN org_id uuid REFERENCES orgs(id) ON DELETE SET NULL;
CREATE INDEX ON tenants (org_id);

-- the owner login in each outlet that may manage the whole organisation
CREATE TABLE org_admins (
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX ON org_admins (org_id, tenant_id);

CREATE TABLE org_join_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  code_hash text NOT NULL UNIQUE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  used_by_tenant uuid REFERENCES tenants(id) ON DELETE SET NULL
);

CREATE TABLE org_menu_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name text NOT NULL,
  sort int NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  is_deleted boolean NOT NULL DEFAULT false
);

CREATE TABLE org_menu_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  category_id uuid REFERENCES org_menu_categories(id) ON DELETE SET NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  price_paise int NOT NULL CHECK (price_paise >= 0),
  tax_rate_bp int CHECK (tax_rate_bp BETWEEN 0 AND 2800),
  is_veg boolean NOT NULL DEFAULT true,
  image_url text NOT NULL DEFAULT '',
  sort int NOT NULL DEFAULT 0,
  addons jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_deleted boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE menu_categories ADD COLUMN central_id uuid;
ALTER TABLE menu_items ADD COLUMN central_id uuid;
-- an outlet set its own price for a central dish; pushes keep it unless asked to reset
ALTER TABLE menu_items ADD COLUMN local_price boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX menu_categories_central_uq ON menu_categories (tenant_id, central_id) WHERE central_id IS NOT NULL;
CREATE UNIQUE INDEX menu_items_central_uq ON menu_items (tenant_id, central_id) WHERE central_id IS NOT NULL;
