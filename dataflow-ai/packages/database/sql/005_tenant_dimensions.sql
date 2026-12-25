-- 005_tenant_dimensions.sql
-- Tenant-aware sales dimensions.
--
-- Until now region / state / city / retailer / beverage_brand were shared by every company:
-- "Texas → South" defined by one company was forced on all others (their rows were rejected),
-- and one company's names were visible to every tenant's loads. After this migration each
-- company owns its own dimension rows:
--   * company_id on every dimension; names are unique per company (sales.tenant_key handles the
--     legacy NULL company as its own tenant);
--   * composite foreign keys (id, company_id) stop a fact or a child dimension from pointing at
--     another company's row;
--   * ids widen from SMALLINT to INTEGER (per-company copies multiply the row count).
--
-- Existing data: every dimension row is assigned to the company that uses it. A row used by
-- several companies stays with one of them and is copied for each of the others, and their facts
-- are repointed to the copy. Names do not change, so every report reads exactly as before.
-- Rows that were shared are recorded in sales.tenant_dimension_split_log. Unused rows keep
-- company_id NULL (legacy, owned by no company).

-- Tenant key: the legacy NULL company is a tenant of its own.
CREATE OR REPLACE FUNCTION sales.tenant_key(p_company_id UUID) RETURNS UUID
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT COALESCE(p_company_id, '00000000-0000-0000-0000-000000000000'::uuid) $$;

-- ───────── 1. Views depend on the columns being widened ─────────
DROP VIEW IF EXISTS sales.v_monthly_sales;
DROP VIEW IF EXISTS sales.v_sale_detail;

-- ───────── 2. SMALLINT → INTEGER ids ─────────
ALTER TABLE sales.region         ALTER COLUMN region_id TYPE INTEGER;
ALTER TABLE sales.state          ALTER COLUMN state_id TYPE INTEGER, ALTER COLUMN region_id TYPE INTEGER;
ALTER TABLE sales.city           ALTER COLUMN state_id TYPE INTEGER;
ALTER TABLE sales.beverage_brand ALTER COLUMN brand_id TYPE INTEGER;
ALTER TABLE sales.sale           ALTER COLUMN brand_id TYPE INTEGER;
ALTER TABLE sales.monthly_sales_agg ALTER COLUMN brand_id TYPE INTEGER, ALTER COLUMN state_id TYPE INTEGER;
ALTER SEQUENCE sales.region_region_id_seq AS INTEGER;
ALTER SEQUENCE sales.state_state_id_seq AS INTEGER;
ALTER SEQUENCE sales.beverage_brand_brand_id_seq AS INTEGER;

-- ───────── 3. Tenant columns; global name uniqueness goes ─────────
ALTER TABLE sales.region         ADD COLUMN IF NOT EXISTS company_id UUID;
ALTER TABLE sales.state          ADD COLUMN IF NOT EXISTS company_id UUID;
ALTER TABLE sales.city           ADD COLUMN IF NOT EXISTS company_id UUID;
ALTER TABLE sales.retailer       ADD COLUMN IF NOT EXISTS company_id UUID;
ALTER TABLE sales.beverage_brand ADD COLUMN IF NOT EXISTS company_id UUID;

ALTER TABLE sales.region         DROP CONSTRAINT IF EXISTS region_region_name_key;
ALTER TABLE sales.state          DROP CONSTRAINT IF EXISTS state_state_name_key;
ALTER TABLE sales.retailer       DROP CONSTRAINT IF EXISTS retailer_retailer_name_key;
ALTER TABLE sales.beverage_brand DROP CONSTRAINT IF EXISTS beverage_brand_brand_name_key;

-- ───────── 4. Ambiguity log ─────────
CREATE TABLE IF NOT EXISTS sales.tenant_dimension_split_log (
    dimension     TEXT NOT NULL,
    original_id   INTEGER NOT NULL,
    name          TEXT NOT NULL,
    owner_count   INTEGER NOT NULL,
    kept_by       UUID,
    copied_for    UUID[] NOT NULL,
    logged_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ───────── 5. Split shared rows per company ─────────
-- Owners come from the facts. keep = the owner that keeps the original row (lowest company id).
CREATE TEMP TABLE own_city ON COMMIT DROP AS
  SELECT DISTINCT sales.tenant_key(f.company_id) AS ck, f.company_id, f.city_id AS old_id FROM sales.sale f;
CREATE TEMP TABLE own_state ON COMMIT DROP AS
  SELECT DISTINCT o.ck, o.company_id, c.state_id AS old_id FROM own_city o JOIN sales.city c ON c.city_id = o.old_id;
CREATE TEMP TABLE own_region ON COMMIT DROP AS
  SELECT DISTINCT o.ck, o.company_id, s.region_id AS old_id FROM own_state o JOIN sales.state s ON s.state_id = o.old_id;
CREATE TEMP TABLE own_retailer ON COMMIT DROP AS
  SELECT DISTINCT sales.tenant_key(f.company_id) AS ck, f.company_id, f.retailer_id AS old_id FROM sales.sale f;
CREATE TEMP TABLE own_brand ON COMMIT DROP AS
  SELECT DISTINCT sales.tenant_key(f.company_id) AS ck, f.company_id, f.brand_id AS old_id FROM sales.sale f;

CREATE TEMP TABLE map_region ON COMMIT DROP AS
  SELECT ck, company_id, old_id, row_number() OVER (PARTITION BY old_id ORDER BY ck) = 1 AS keep, NULL::INTEGER AS new_id FROM own_region;
CREATE TEMP TABLE map_state ON COMMIT DROP AS
  SELECT ck, company_id, old_id, row_number() OVER (PARTITION BY old_id ORDER BY ck) = 1 AS keep, NULL::INTEGER AS new_id FROM own_state;
CREATE TEMP TABLE map_city ON COMMIT DROP AS
  SELECT ck, company_id, old_id, row_number() OVER (PARTITION BY old_id ORDER BY ck) = 1 AS keep, NULL::INTEGER AS new_id FROM own_city;
CREATE TEMP TABLE map_retailer ON COMMIT DROP AS
  SELECT ck, company_id, old_id, row_number() OVER (PARTITION BY old_id ORDER BY ck) = 1 AS keep, NULL::INTEGER AS new_id FROM own_retailer;
CREATE TEMP TABLE map_brand ON COMMIT DROP AS
  SELECT ck, company_id, old_id, row_number() OVER (PARTITION BY old_id ORDER BY ck) = 1 AS keep, NULL::INTEGER AS new_id FROM own_brand;
CREATE INDEX ON map_region (old_id, ck);
CREATE INDEX ON map_state (old_id, ck);
CREATE INDEX ON map_city (old_id, ck);
CREATE INDEX ON map_retailer (old_id, ck);
CREATE INDEX ON map_brand (old_id, ck);

INSERT INTO sales.tenant_dimension_split_log (dimension, original_id, name, owner_count, kept_by, copied_for)
SELECT 'region', m.old_id, r.region_name, count(*), (array_agg(m.company_id) FILTER (WHERE m.keep))[1], array_agg(m.company_id) FILTER (WHERE NOT m.keep)
FROM map_region m JOIN sales.region r ON r.region_id = m.old_id GROUP BY m.old_id, r.region_name HAVING count(*) > 1
UNION ALL
SELECT 'state', m.old_id, s.state_name, count(*), (array_agg(m.company_id) FILTER (WHERE m.keep))[1], array_agg(m.company_id) FILTER (WHERE NOT m.keep)
FROM map_state m JOIN sales.state s ON s.state_id = m.old_id GROUP BY m.old_id, s.state_name HAVING count(*) > 1
UNION ALL
SELECT 'city', m.old_id, c.city_name, count(*), (array_agg(m.company_id) FILTER (WHERE m.keep))[1], array_agg(m.company_id) FILTER (WHERE NOT m.keep)
FROM map_city m JOIN sales.city c ON c.city_id = m.old_id GROUP BY m.old_id, c.city_name HAVING count(*) > 1
UNION ALL
SELECT 'retailer', m.old_id, r.retailer_name, count(*), (array_agg(m.company_id) FILTER (WHERE m.keep))[1], array_agg(m.company_id) FILTER (WHERE NOT m.keep)
FROM map_retailer m JOIN sales.retailer r ON r.retailer_id = m.old_id GROUP BY m.old_id, r.retailer_name HAVING count(*) > 1
UNION ALL
SELECT 'beverage_brand', m.old_id, b.brand_name, count(*), (array_agg(m.company_id) FILTER (WHERE m.keep))[1], array_agg(m.company_id) FILTER (WHERE NOT m.keep)
FROM map_brand m JOIN sales.beverage_brand b ON b.brand_id = m.old_id GROUP BY m.old_id, b.brand_name HAVING count(*) > 1;

-- Regions
UPDATE map_region SET new_id = old_id WHERE keep;
UPDATE sales.region r SET company_id = m.company_id FROM map_region m WHERE m.keep AND r.region_id = m.old_id;
INSERT INTO sales.region (company_id, region_name)
  SELECT m.company_id, r.region_name FROM map_region m JOIN sales.region r ON r.region_id = m.old_id WHERE NOT m.keep;
UPDATE map_region m SET new_id = r2.region_id
  FROM sales.region r0, sales.region r2
  WHERE NOT m.keep AND r0.region_id = m.old_id AND r2.region_name = r0.region_name AND sales.tenant_key(r2.company_id) = m.ck;

-- States (each company's state points to that company's region)
ALTER TABLE map_state ADD COLUMN old_region_id INTEGER;
UPDATE map_state m SET old_region_id = s.region_id FROM sales.state s WHERE s.state_id = m.old_id;
UPDATE map_state SET new_id = old_id WHERE keep;
UPDATE sales.state s SET company_id = m.company_id, region_id = mr.new_id
  FROM map_state m JOIN map_region mr ON mr.old_id = m.old_region_id AND mr.ck = m.ck
  WHERE m.keep AND s.state_id = m.old_id;
INSERT INTO sales.state (company_id, state_name, region_id)
  SELECT m.company_id, s.state_name, mr.new_id
  FROM map_state m JOIN sales.state s ON s.state_id = m.old_id JOIN map_region mr ON mr.old_id = m.old_region_id AND mr.ck = m.ck
  WHERE NOT m.keep;
UPDATE map_state m SET new_id = s2.state_id
  FROM sales.state s0, sales.state s2
  WHERE NOT m.keep AND s0.state_id = m.old_id AND s2.state_name = s0.state_name AND sales.tenant_key(s2.company_id) = m.ck;

-- Cities (each company's city points to that company's state)
ALTER TABLE map_city ADD COLUMN old_state_id INTEGER;
UPDATE map_city m SET old_state_id = c.state_id FROM sales.city c WHERE c.city_id = m.old_id;
UPDATE map_city SET new_id = old_id WHERE keep;
UPDATE sales.city c SET company_id = m.company_id, state_id = ms.new_id
  FROM map_city m JOIN map_state ms ON ms.old_id = m.old_state_id AND ms.ck = m.ck
  WHERE m.keep AND c.city_id = m.old_id;
INSERT INTO sales.city (company_id, state_id, city_name)
  SELECT m.company_id, ms.new_id, c.city_name
  FROM map_city m JOIN sales.city c ON c.city_id = m.old_id JOIN map_state ms ON ms.old_id = m.old_state_id AND ms.ck = m.ck
  WHERE NOT m.keep;
UPDATE map_city m SET new_id = c2.city_id
  FROM sales.city c0, map_state ms, sales.city c2
  WHERE NOT m.keep AND c0.city_id = m.old_id AND ms.old_id = m.old_state_id AND ms.ck = m.ck
    AND c2.state_id = ms.new_id AND c2.city_name = c0.city_name;

-- Retailers and brands
UPDATE map_retailer SET new_id = old_id WHERE keep;
UPDATE sales.retailer r SET company_id = m.company_id FROM map_retailer m WHERE m.keep AND r.retailer_id = m.old_id;
INSERT INTO sales.retailer (company_id, retailer_name)
  SELECT m.company_id, r.retailer_name FROM map_retailer m JOIN sales.retailer r ON r.retailer_id = m.old_id WHERE NOT m.keep;
UPDATE map_retailer m SET new_id = r2.retailer_id
  FROM sales.retailer r0, sales.retailer r2
  WHERE NOT m.keep AND r0.retailer_id = m.old_id AND r2.retailer_name = r0.retailer_name AND sales.tenant_key(r2.company_id) = m.ck;

UPDATE map_brand SET new_id = old_id WHERE keep;
UPDATE sales.beverage_brand b SET company_id = m.company_id FROM map_brand m WHERE m.keep AND b.brand_id = m.old_id;
INSERT INTO sales.beverage_brand (company_id, brand_name)
  SELECT m.company_id, b.brand_name FROM map_brand m JOIN sales.beverage_brand b ON b.brand_id = m.old_id WHERE NOT m.keep;
UPDATE map_brand m SET new_id = b2.brand_id
  FROM sales.beverage_brand b0, sales.beverage_brand b2
  WHERE NOT m.keep AND b0.brand_id = m.old_id AND b2.brand_name = b0.brand_name AND sales.tenant_key(b2.company_id) = m.ck;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM map_region WHERE new_id IS NULL) OR EXISTS (SELECT 1 FROM map_state WHERE new_id IS NULL)
     OR EXISTS (SELECT 1 FROM map_city WHERE new_id IS NULL) OR EXISTS (SELECT 1 FROM map_retailer WHERE new_id IS NULL)
     OR EXISTS (SELECT 1 FROM map_brand WHERE new_id IS NULL) THEN
    RAISE EXCEPTION 'tenant dimension split left unmapped rows; migration rolled back';
  END IF;
END $$;

-- Facts follow their company's copies (one pass, only rows whose ids change)
UPDATE sales.sale f
   SET city_id     = (SELECT m.new_id FROM map_city m     WHERE m.old_id = f.city_id     AND m.ck = sales.tenant_key(f.company_id)),
       retailer_id = (SELECT m.new_id FROM map_retailer m WHERE m.old_id = f.retailer_id AND m.ck = sales.tenant_key(f.company_id)),
       brand_id    = (SELECT m.new_id FROM map_brand m    WHERE m.old_id = f.brand_id    AND m.ck = sales.tenant_key(f.company_id))
 WHERE EXISTS (SELECT 1 FROM map_city m     WHERE m.old_id = f.city_id     AND m.ck = sales.tenant_key(f.company_id) AND NOT m.keep)
    OR EXISTS (SELECT 1 FROM map_retailer m WHERE m.old_id = f.retailer_id AND m.ck = sales.tenant_key(f.company_id) AND NOT m.keep)
    OR EXISTS (SELECT 1 FROM map_brand m    WHERE m.old_id = f.brand_id    AND m.ck = sales.tenant_key(f.company_id) AND NOT m.keep);

-- ───────── 6. Per-company uniqueness and cross-tenant protection ─────────
CREATE UNIQUE INDEX IF NOT EXISTS uq_region_tenant_name   ON sales.region (sales.tenant_key(company_id), region_name);
CREATE UNIQUE INDEX IF NOT EXISTS uq_state_tenant_name    ON sales.state (sales.tenant_key(company_id), state_name);
CREATE UNIQUE INDEX IF NOT EXISTS uq_retailer_tenant_name ON sales.retailer (sales.tenant_key(company_id), retailer_name);
CREATE UNIQUE INDEX IF NOT EXISTS uq_brand_tenant_name    ON sales.beverage_brand (sales.tenant_key(company_id), brand_name);
-- uq_city_state (state_id, city_name) stays: a state now belongs to exactly one company.

ALTER TABLE sales.region         ADD CONSTRAINT uq_region_id_company   UNIQUE (region_id, company_id);
ALTER TABLE sales.state          ADD CONSTRAINT uq_state_id_company    UNIQUE (state_id, company_id);
ALTER TABLE sales.city           ADD CONSTRAINT uq_city_id_company     UNIQUE (city_id, company_id);
ALTER TABLE sales.retailer       ADD CONSTRAINT uq_retailer_id_company UNIQUE (retailer_id, company_id);
ALTER TABLE sales.beverage_brand ADD CONSTRAINT uq_brand_id_company    UNIQUE (brand_id, company_id);

-- MATCH SIMPLE: checked whenever company_id is set (legacy rows without a company are not).
ALTER TABLE sales.state ADD CONSTRAINT fk_state_region_tenant FOREIGN KEY (region_id, company_id) REFERENCES sales.region (region_id, company_id);
ALTER TABLE sales.city  ADD CONSTRAINT fk_city_state_tenant   FOREIGN KEY (state_id, company_id)  REFERENCES sales.state (state_id, company_id);
ALTER TABLE sales.sale  ADD CONSTRAINT fk_sale_city_tenant     FOREIGN KEY (city_id, company_id)     REFERENCES sales.city (city_id, company_id);
ALTER TABLE sales.sale  ADD CONSTRAINT fk_sale_retailer_tenant FOREIGN KEY (retailer_id, company_id) REFERENCES sales.retailer (retailer_id, company_id);
ALTER TABLE sales.sale  ADD CONSTRAINT fk_sale_brand_tenant    FOREIGN KEY (brand_id, company_id)    REFERENCES sales.beverage_brand (brand_id, company_id);

-- ───────── 7. Views (unchanged definitions) and the monthly aggregate ─────────
CREATE VIEW sales.v_sale_detail AS
SELECT f.sale_id, f.company_id, f.dataset_id, f.dataset_version_id, f.invoice_date,
       r.retailer_name AS retailer, f.source_retailer_id,
       rg.region_name AS region, st.state_name AS state, c.city_name AS city,
       b.brand_name AS beverage_brand,
       f.price_per_unit, f.units_sold, f.total_sales, f.operating_profit,
       CASE WHEN f.total_sales = 0 THEN NULL
            ELSE ROUND(f.operating_profit / f.total_sales, 6) END AS operating_margin
FROM sales.sale f
JOIN sales.retailer r        ON r.retailer_id = f.retailer_id
JOIN sales.city c            ON c.city_id = f.city_id
JOIN sales.state st          ON st.state_id = c.state_id
JOIN sales.region rg         ON rg.region_id = st.region_id
JOIN sales.beverage_brand b  ON b.brand_id = f.brand_id;

CREATE VIEW sales.v_monthly_sales AS
SELECT m.company_id, m.dataset_id, m.sales_month, r.retailer_name AS retailer, b.brand_name AS beverage_brand,
       rg.region_name AS region, st.state_name AS state,
       m.record_count, m.units_sold, m.total_sales, m.operating_profit
FROM sales.monthly_sales_agg m
JOIN sales.retailer r       ON r.retailer_id = m.retailer_id
JOIN sales.beverage_brand b ON b.brand_id = m.brand_id
JOIN sales.state st         ON st.state_id = m.state_id
JOIN sales.region rg        ON rg.region_id = st.region_id;

SELECT sales.rebuild_monthly_sales(NULL);
ANALYZE sales.region, sales.state, sales.city, sales.retailer, sales.beverage_brand, sales.sale;
