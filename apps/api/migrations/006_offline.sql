-- Offline billing: bills made on a POS device without internet, synced later.
ALTER TABLE orders ADD COLUMN offline_key text;
ALTER TABLE orders ADD COLUMN offline_device text;
ALTER TABLE orders ADD COLUMN offline_meta jsonb;
CREATE UNIQUE INDEX orders_offline_uq ON orders (tenant_id, offline_key) WHERE offline_key IS NOT NULL;
