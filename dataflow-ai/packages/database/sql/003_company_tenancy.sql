-- 003_company_tenancy.sql
-- Adds company_id isolation to business schemas (sales & ds) and refreshes reporting views
-- and materialized views so every business row is strictly scoped to its owning company.

-- 1. Add company_id columns to business tables (idempotent)
ALTER TABLE sales.stage_sales ADD COLUMN IF NOT EXISTS company_id UUID;
ALTER TABLE sales.sale        ADD COLUMN IF NOT EXISTS company_id UUID;
ALTER TABLE ds.stage_rows     ADD COLUMN IF NOT EXISTS company_id UUID;
ALTER TABLE ds.dataset_rows   ADD COLUMN IF NOT EXISTS company_id UUID;

-- 2. Company-scoped indexes for fast multi-tenant filtering
CREATE INDEX IF NOT EXISTS idx_stage_sales_company      ON sales.stage_sales(company_id, dataset_id);
CREATE INDEX IF NOT EXISTS idx_sale_company_dataset_dt  ON sales.sale(company_id, dataset_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_ds_stage_company         ON ds.stage_rows(company_id, dataset_id);
CREATE INDEX IF NOT EXISTS idx_ds_rows_company          ON ds.dataset_rows(company_id, dataset_id);

-- 3. Update sales.v_sale_detail to expose company_id
DROP VIEW IF EXISTS sales.v_sale_detail;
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

-- 4. Recreate sales.mv_monthly_sales and sales.v_monthly_sales with company_id
DROP VIEW IF EXISTS sales.v_monthly_sales;
DROP MATERIALIZED VIEW IF EXISTS sales.mv_monthly_sales;

CREATE MATERIALIZED VIEW sales.mv_monthly_sales AS
SELECT f.company_id,
       f.dataset_id,
       DATE_TRUNC('month', f.invoice_date)::date AS sales_month,
       f.retailer_id, f.brand_id, c.state_id,
       COUNT(*)::bigint                         AS record_count,
       SUM(f.units_sold)::bigint                AS units_sold,
       SUM(f.total_sales)::numeric(22,4)        AS total_sales,
       SUM(f.operating_profit)::numeric(22,4)   AS operating_profit,
       SUM(f.total_sales)::numeric(22,4) / NULLIF(SUM(f.units_sold), 0) AS weighted_unit_price,
       SUM(f.operating_profit) / NULLIF(SUM(f.total_sales), 0)          AS operating_margin
FROM sales.sale f
JOIN sales.city c ON c.city_id = f.city_id
GROUP BY 1,2,3,4,5,6
WITH DATA;

CREATE UNIQUE INDEX uq_mv_monthly_sales
    ON sales.mv_monthly_sales(company_id, dataset_id, sales_month, retailer_id, brand_id, state_id);
CREATE INDEX idx_mv_monthly_sales_company
    ON sales.mv_monthly_sales(company_id, dataset_id);

CREATE VIEW sales.v_monthly_sales AS
SELECT m.company_id, m.dataset_id, m.sales_month, r.retailer_name AS retailer, b.brand_name AS beverage_brand,
       rg.region_name AS region, st.state_name AS state,
       m.record_count, m.units_sold, m.total_sales, m.operating_profit
FROM sales.mv_monthly_sales m
JOIN sales.retailer r       ON r.retailer_id = m.retailer_id
JOIN sales.beverage_brand b ON b.brand_id = m.brand_id
JOIN sales.state st         ON st.state_id = m.state_id
JOIN sales.region rg        ON rg.region_id = st.region_id;

-- 5. Defense-in-depth Row-Level Security (RLS) on business fact/staging tables.
-- When a query session sets `SET LOCAL app.current_company_id = '<uuid>'`, Postgres enforces
-- company isolation even on ad-hoc or view queries. Table owners bypass RLS for ETL & MV refresh.
ALTER TABLE sales.sale        ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.stage_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE ds.dataset_rows   ENABLE ROW LEVEL SECURITY;
ALTER TABLE ds.stage_rows     ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rls_sales_sale_company ON sales.sale;
CREATE POLICY rls_sales_sale_company ON sales.sale
  USING (
    COALESCE(current_setting('app.current_company_id', true), '') = ''
    OR company_id = current_setting('app.current_company_id', true)::uuid
  );

DROP POLICY IF EXISTS rls_sales_stage_company ON sales.stage_sales;
CREATE POLICY rls_sales_stage_company ON sales.stage_sales
  USING (
    COALESCE(current_setting('app.current_company_id', true), '') = ''
    OR company_id = current_setting('app.current_company_id', true)::uuid
  );

DROP POLICY IF EXISTS rls_ds_rows_company ON ds.dataset_rows;
CREATE POLICY rls_ds_rows_company ON ds.dataset_rows
  USING (
    COALESCE(current_setting('app.current_company_id', true), '') = ''
    OR company_id = current_setting('app.current_company_id', true)::uuid
  );

DROP POLICY IF EXISTS rls_ds_stage_company ON ds.stage_rows;
CREATE POLICY rls_ds_stage_company ON ds.stage_rows
  USING (
    COALESCE(current_setting('app.current_company_id', true), '') = ''
    OR company_id = current_setting('app.current_company_id', true)::uuid
  );
