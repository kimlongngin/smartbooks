-- 007_fact_tenant_fk.sql
-- Faster fact loads with the same (now complete) tenant integrity.
--
-- Until now every sales.sale row was checked by 6 dimension foreign keys: the original
-- single-column ones (retailer_id / city_id / brand_id → exists) and the tenant ones from 005
-- ((id, company_id) → same company). The tenant keys are MATCH SIMPLE, so they are skipped for the
-- legacy NULL-company tenant, and the single-column keys only prove existence. Each check is a
-- trigger call per row, and they dominated publishing (242k rows: 11.8 s with all, 6.5 s without
-- the 3 single-column ones).
--
-- Here every table involved gets a stored, never-NULL tenant column (= sales.tenant_key(company_id))
-- and the facts reference (id, tenant). One key per dimension then proves both that the row exists
-- and that it belongs to the same company, for every tenant including the NULL-company one.
--
-- Note: adding a stored generated column rewrites sales.sale (ACCESS EXCLUSIVE lock while it runs).
-- Rollback: see the end of this file.

-- 1. Tenant column on the referenced dimensions, unique together with the id.
ALTER TABLE sales.retailer       ADD COLUMN IF NOT EXISTS tenant UUID GENERATED ALWAYS AS (COALESCE(company_id, '00000000-0000-0000-0000-000000000000'::uuid)) STORED NOT NULL;
ALTER TABLE sales.city           ADD COLUMN IF NOT EXISTS tenant UUID GENERATED ALWAYS AS (COALESCE(company_id, '00000000-0000-0000-0000-000000000000'::uuid)) STORED NOT NULL;
ALTER TABLE sales.beverage_brand ADD COLUMN IF NOT EXISTS tenant UUID GENERATED ALWAYS AS (COALESCE(company_id, '00000000-0000-0000-0000-000000000000'::uuid)) STORED NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_retailer_id_tenant') THEN
    ALTER TABLE sales.retailer ADD CONSTRAINT uq_retailer_id_tenant UNIQUE (retailer_id, tenant);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_city_id_tenant') THEN
    ALTER TABLE sales.city ADD CONSTRAINT uq_city_id_tenant UNIQUE (city_id, tenant);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_brand_id_tenant') THEN
    ALTER TABLE sales.beverage_brand ADD CONSTRAINT uq_brand_id_tenant UNIQUE (brand_id, tenant);
  END IF;
END $$;

-- 2. Tenant column on the facts (rewrites the table once).
ALTER TABLE sales.sale ADD COLUMN IF NOT EXISTS tenant UUID GENERATED ALWAYS AS (COALESCE(company_id, '00000000-0000-0000-0000-000000000000'::uuid)) STORED NOT NULL;

-- 3. One full tenant key per dimension (validated against every existing row).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_sale_retailer_tenant_key') THEN
    ALTER TABLE sales.sale ADD CONSTRAINT fk_sale_retailer_tenant_key FOREIGN KEY (retailer_id, tenant) REFERENCES sales.retailer (retailer_id, tenant);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_sale_city_tenant_key') THEN
    ALTER TABLE sales.sale ADD CONSTRAINT fk_sale_city_tenant_key FOREIGN KEY (city_id, tenant) REFERENCES sales.city (city_id, tenant);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_sale_brand_tenant_key') THEN
    ALTER TABLE sales.sale ADD CONSTRAINT fk_sale_brand_tenant_key FOREIGN KEY (brand_id, tenant) REFERENCES sales.beverage_brand (brand_id, tenant);
  END IF;
END $$;

-- 4. The six keys they replace.
ALTER TABLE sales.sale DROP CONSTRAINT IF EXISTS sale_retailer_id_fkey;
ALTER TABLE sales.sale DROP CONSTRAINT IF EXISTS sale_city_id_fkey;
ALTER TABLE sales.sale DROP CONSTRAINT IF EXISTS sale_brand_id_fkey;
ALTER TABLE sales.sale DROP CONSTRAINT IF EXISTS fk_sale_retailer_tenant;
ALTER TABLE sales.sale DROP CONSTRAINT IF EXISTS fk_sale_city_tenant;
ALTER TABLE sales.sale DROP CONSTRAINT IF EXISTS fk_sale_brand_tenant;

ANALYZE sales.sale;

-- Rollback (manual):
--   ALTER TABLE sales.sale ADD CONSTRAINT sale_retailer_id_fkey FOREIGN KEY (retailer_id) REFERENCES sales.retailer(retailer_id);
--   ALTER TABLE sales.sale ADD CONSTRAINT sale_city_id_fkey FOREIGN KEY (city_id) REFERENCES sales.city(city_id);
--   ALTER TABLE sales.sale ADD CONSTRAINT sale_brand_id_fkey FOREIGN KEY (brand_id) REFERENCES sales.beverage_brand(brand_id);
--   ALTER TABLE sales.sale ADD CONSTRAINT fk_sale_retailer_tenant FOREIGN KEY (retailer_id, company_id) REFERENCES sales.retailer(retailer_id, company_id);
--   ALTER TABLE sales.sale ADD CONSTRAINT fk_sale_city_tenant FOREIGN KEY (city_id, company_id) REFERENCES sales.city(city_id, company_id);
--   ALTER TABLE sales.sale ADD CONSTRAINT fk_sale_brand_tenant FOREIGN KEY (brand_id, company_id) REFERENCES sales.beverage_brand(brand_id, company_id);
--   ALTER TABLE sales.sale DROP COLUMN tenant;  -- drops the three *_tenant_key constraints with it
--   ALTER TABLE sales.retailer DROP COLUMN tenant; ALTER TABLE sales.city DROP COLUMN tenant; ALTER TABLE sales.beverage_brand DROP COLUMN tenant;
--   DELETE FROM public.dataflow_business_migrations WHERE name = '007_fact_tenant_fk.sql';  -- and remove this file
