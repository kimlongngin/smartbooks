-- 001_sales_3nf.sql
-- Adapted from docs/reference/postgresql_sales_3nf_hybrid.sql (the provided reference schema).
-- Changes vs reference (documented in docs/ARCHITECTURE.md):
--   * every staging/fact row carries dataset_id + dataset_version_id so data is isolated per
--     uploaded dataset and per user (server-side authorization filters on dataset_id);
--   * staging keeps the original 1-based sheet row number for quarantine / lineage;
--   * the loader is executed by the ETL worker with parameterized statements (not psql \copy);
--   * the monthly materialized view is keyed by dataset_id as well.
-- Dimension tables (region/state/city/retailer/beverage_brand) are shared reference data.
-- NOTE: source "Retailer ID" is NOT a unique retailer identifier; it is kept as
--       sale.source_retailer_id only. Retailers are keyed by surrogate retailer_id.

CREATE SCHEMA IF NOT EXISTS sales;

CREATE TABLE IF NOT EXISTS sales.stage_sales (
    stage_row_id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    import_batch       TEXT NOT NULL,
    dataset_id         UUID NOT NULL,
    dataset_version_id UUID NOT NULL,
    source_row_number  INTEGER NOT NULL,
    retailer           TEXT,
    retailer_id        TEXT,
    invoice_date       TEXT,
    region             TEXT,
    state              TEXT,
    city               TEXT,
    beverage_brand     TEXT,
    price_per_unit     TEXT,
    units_sold         TEXT,
    total_sales        TEXT,
    operating_profit   TEXT,
    operating_margin   TEXT,
    loaded_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_stage_version_row UNIQUE (dataset_version_id, source_row_number)
);
CREATE INDEX IF NOT EXISTS idx_stage_sales_dataset ON sales.stage_sales(dataset_id);

CREATE TABLE IF NOT EXISTS sales.region (
    region_id   SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    region_name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS sales.state (
    state_id   SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    region_id  SMALLINT NOT NULL REFERENCES sales.region(region_id),
    state_name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS sales.city (
    city_id   INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    state_id  SMALLINT NOT NULL REFERENCES sales.state(state_id),
    city_name TEXT NOT NULL,
    CONSTRAINT uq_city_state UNIQUE (state_id, city_name)
);
CREATE TABLE IF NOT EXISTS sales.retailer (
    retailer_id   INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    retailer_name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS sales.beverage_brand (
    brand_id   SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    brand_name TEXT NOT NULL UNIQUE
);

-- Each Excel data row is an observed sales record. No unique business invoice id exists.
CREATE TABLE IF NOT EXISTS sales.sale (
    sale_id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    dataset_id          UUID NOT NULL,
    dataset_version_id  UUID NOT NULL,
    source_stage_row_id BIGINT NOT NULL UNIQUE REFERENCES sales.stage_sales(stage_row_id) ON DELETE CASCADE,
    retailer_id         INTEGER NOT NULL REFERENCES sales.retailer(retailer_id),
    city_id             INTEGER NOT NULL REFERENCES sales.city(city_id),
    brand_id            SMALLINT NOT NULL REFERENCES sales.beverage_brand(brand_id),
    invoice_date        DATE NOT NULL,
    source_retailer_id  BIGINT,
    price_per_unit      NUMERIC(18,4) NOT NULL CHECK (price_per_unit >= 0),
    units_sold          INTEGER NOT NULL CHECK (units_sold >= 0),
    total_sales         NUMERIC(20,4) NOT NULL CHECK (total_sales >= 0),
    operating_profit    NUMERIC(20,4) NOT NULL,
    CONSTRAINT ck_total_sales CHECK (abs(total_sales - (price_per_unit * units_sold)) <= 0.02)
);

CREATE INDEX IF NOT EXISTS idx_sale_dataset_date   ON sales.sale(dataset_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_sale_date           ON sales.sale(invoice_date);
CREATE INDEX IF NOT EXISTS idx_sale_brand_date     ON sales.sale(brand_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_sale_retailer_date  ON sales.sale(retailer_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_sale_city_date      ON sales.sale(city_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_city_state          ON sales.city(state_id);
CREATE INDEX IF NOT EXISTS idx_state_region        ON sales.state(region_id);

CREATE OR REPLACE VIEW sales.v_sale_detail AS
SELECT f.sale_id, f.dataset_id, f.dataset_version_id, f.invoice_date,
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

-- Reporting-only pre-aggregation (selective denormalization). Source of truth remains sales.sale.
CREATE MATERIALIZED VIEW IF NOT EXISTS sales.mv_monthly_sales AS
SELECT f.dataset_id,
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
GROUP BY 1,2,3,4,5
WITH DATA;
CREATE UNIQUE INDEX IF NOT EXISTS uq_mv_monthly_sales
    ON sales.mv_monthly_sales(dataset_id, sales_month, retailer_id, brand_id, state_id);

-- Normalized reporting view over the materialized aggregate (names instead of ids).
CREATE OR REPLACE VIEW sales.v_monthly_sales AS
SELECT m.dataset_id, m.sales_month, r.retailer_name AS retailer, b.brand_name AS beverage_brand,
       rg.region_name AS region, st.state_name AS state,
       m.record_count, m.units_sold, m.total_sales, m.operating_profit
FROM sales.mv_monthly_sales m
JOIN sales.retailer r       ON r.retailer_id = m.retailer_id
JOIN sales.beverage_brand b ON b.brand_id = m.brand_id
JOIN sales.state st         ON st.state_id = m.state_id
JOIN sales.region rg        ON rg.region_id = st.region_id;
