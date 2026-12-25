-- PostgreSQL 14+ | Retailer Sales Workbook -> 3NF operational model + reporting aggregate
-- Source: 'Sale Dashboard Report .xlsx', Data!B3:M9651 (9,648 records).
-- IMPORTANT: source Retailer ID is NOT a unique retailer identifier; retailer names are
-- used as deduplication keys *for this dataset only*. See notes below.
-- IMPORT: Export Data!B3:M9651 from Excel as UTF-8 CSV including its header row.
-- Then run this SQL in psql; use the \copy example below after schema creation.

BEGIN;
CREATE SCHEMA IF NOT EXISTS sales;

-- Raw landing/staging keeps original source values as text, avoiding failed CSV loads.
CREATE TABLE IF NOT EXISTS sales.stage_sales (
    stage_row_id    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    import_batch    TEXT NOT NULL DEFAULT 'initial',
    retailer        TEXT,
    retailer_id     TEXT,
    invoice_date    TEXT, -- Excel serial date or ISO date
    region          TEXT,
    state           TEXT,
    city            TEXT,
    beverage_brand  TEXT,
    price_per_unit  TEXT,
    units_sold      TEXT,
    total_sales     TEXT,
    operating_profit TEXT,
    operating_margin TEXT,
    loaded_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Normalized reference tables: a state belongs to a region, a city belongs to a state.
CREATE TABLE IF NOT EXISTS sales.region (
    region_id SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    region_name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS sales.state (
    state_id SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    region_id SMALLINT NOT NULL REFERENCES sales.region(region_id),
    state_name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS sales.city (
    city_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    state_id SMALLINT NOT NULL REFERENCES sales.state(state_id),
    city_name TEXT NOT NULL,
    CONSTRAINT uq_city_state UNIQUE (state_id, city_name)
);
CREATE TABLE IF NOT EXISTS sales.retailer (
    retailer_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    retailer_name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS sales.beverage_brand (
    brand_id SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    brand_name TEXT NOT NULL UNIQUE
);

-- Each Excel data row is an observed sales record. No unique business invoice
-- identifier exists, so do NOT enforce UNIQUE(retailer,date,city,brand).
CREATE TABLE IF NOT EXISTS sales.sale (
    sale_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_stage_row_id BIGINT NOT NULL UNIQUE REFERENCES sales.stage_sales(stage_row_id),
    retailer_id INTEGER NOT NULL REFERENCES sales.retailer(retailer_id),
    city_id INTEGER NOT NULL REFERENCES sales.city(city_id),
    brand_id SMALLINT NOT NULL REFERENCES sales.beverage_brand(brand_id),
    invoice_date DATE NOT NULL,
    source_retailer_id BIGINT, -- original workbook identifier; NOT a reference to retailer PK
    price_per_unit NUMERIC(18,4) NOT NULL CHECK(price_per_unit >= 0),
    units_sold INTEGER NOT NULL CHECK(units_sold >= 0),
    total_sales NUMERIC(20,4) NOT NULL CHECK(total_sales >= 0),
    operating_profit NUMERIC(20,4) NOT NULL,
    CONSTRAINT ck_total_sales CHECK (
        abs(total_sales - (price_per_unit * units_sold)) <= 0.02
    )
);

CREATE INDEX IF NOT EXISTS idx_sale_date ON sales.sale(invoice_date);
CREATE INDEX IF NOT EXISTS idx_sale_brand_date ON sales.sale(brand_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_sale_retailer_date ON sales.sale(retailer_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_sale_city_date ON sales.sale(city_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_city_state ON sales.city(state_id);
CREATE INDEX IF NOT EXISTS idx_state_region ON sales.state(region_id);
COMMIT;

-- psql import example (not SQL sent to PostgreSQL server):
-- \copy sales.stage_sales(retailer, retailer_id, invoice_date, region, state, city, beverage_brand, price_per_unit, units_sold, total_sales, operating_profit, operating_margin) FROM '/absolute/path/retailer_sales.csv' WITH (FORMAT csv, HEADER true, ENCODING 'UTF8');
-- CSV must contain exactly these 12 columns, without the title/blank rows.

-- Execute the following load in psql AFTER staging has been populated.
-- Multiple imports may coexist in staging, and re-running this load is idempotent.
BEGIN;
INSERT INTO sales.region(region_name)
SELECT DISTINCT btrim(region)
FROM sales.stage_sales
WHERE nullif(btrim(region), '') IS NOT NULL
ON CONFLICT(region_name) DO NOTHING;

INSERT INTO sales.state(state_name, region_id)
SELECT DISTINCT btrim(s.state), r.region_id
FROM sales.stage_sales s
JOIN sales.region r ON r.region_name = btrim(s.region)
WHERE nullif(btrim(s.state), '') IS NOT NULL
ON CONFLICT(state_name) DO NOTHING;

-- Check state-to-region inconsistencies; none were observed in the source workbook.
DO $$ BEGIN
    IF EXISTS (
        SELECT 1 FROM sales.stage_sales x
        JOIN sales.state s ON s.state_name = btrim(x.state)
        JOIN sales.region r ON r.region_name = btrim(x.region)
        WHERE s.region_id <> r.region_id
    ) THEN
        RAISE EXCEPTION 'Inconsistent state-to-region mapping in staging';
    END IF;
END $$;

INSERT INTO sales.city(state_id, city_name)
SELECT DISTINCT st.state_id, btrim(x.city)
FROM sales.stage_sales x
JOIN sales.state st ON st.state_name = btrim(x.state)
WHERE nullif(btrim(x.city), '') IS NOT NULL
ON CONFLICT(state_id, city_name) DO NOTHING;

INSERT INTO sales.retailer(retailer_name)
SELECT DISTINCT btrim(retailer)
FROM sales.stage_sales
WHERE nullif(btrim(retailer), '') IS NOT NULL
ON CONFLICT(retailer_name) DO NOTHING;

INSERT INTO sales.beverage_brand(brand_name)
SELECT DISTINCT btrim(beverage_brand)
FROM sales.stage_sales
WHERE nullif(btrim(beverage_brand), '') IS NOT NULL
ON CONFLICT(brand_name) DO NOTHING;

INSERT INTO sales.sale (
    source_stage_row_id, retailer_id, city_id, brand_id, invoice_date,
    source_retailer_id, price_per_unit, units_sold, total_sales, operating_profit
)
SELECT
    s.stage_row_id, rt.retailer_id, ct.city_id, br.brand_id,
    CASE
      WHEN btrim(s.invoice_date) ~ '^[0-9]+([.]0+)?$'
        THEN DATE '1899-12-30' + btrim(s.invoice_date)::numeric::integer
      ELSE btrim(s.invoice_date)::date
    END,
    nullif(btrim(s.retailer_id), '')::bigint,
    btrim(s.price_per_unit)::numeric(18,4),
    btrim(s.units_sold)::integer,
    btrim(s.total_sales)::numeric(20,4),
    btrim(s.operating_profit)::numeric(20,4)
FROM sales.stage_sales s
JOIN sales.retailer rt ON rt.retailer_name = btrim(s.retailer)
JOIN sales.state st ON st.state_name = btrim(s.state)
JOIN sales.city ct ON ct.state_id = st.state_id AND ct.city_name = btrim(s.city)
JOIN sales.beverage_brand br ON br.brand_name = btrim(s.beverage_brand)
ON CONFLICT(source_stage_row_id) DO NOTHING;
COMMIT;

-- Normalized reporting interface: no repeated region/state names in the fact table.
CREATE OR REPLACE VIEW sales.v_sale_detail AS
SELECT f.sale_id, f.invoice_date, r.retailer_name AS retailer,
       f.source_retailer_id, rg.region_name AS region, st.state_name AS state,
       c.city_name AS city, b.brand_name AS beverage_brand,
       f.price_per_unit, f.units_sold, f.total_sales, f.operating_profit,
       CASE WHEN f.total_sales = 0 THEN NULL
            ELSE ROUND(f.operating_profit / f.total_sales, 6) END AS operating_margin
FROM sales.sale f
JOIN sales.retailer r ON r.retailer_id = f.retailer_id
JOIN sales.city c ON c.city_id = f.city_id
JOIN sales.state st ON st.state_id = c.state_id
JOIN sales.region rg ON rg.region_id = st.region_id
JOIN sales.beverage_brand b ON b.brand_id = f.brand_id;

-- Selective denormalization: pre-aggregated monthly sales to accelerate dashboards.
-- This is reporting-only; transactional source of truth remains normalized.
CREATE MATERIALIZED VIEW IF NOT EXISTS sales.mv_monthly_sales AS
SELECT DATE_TRUNC('month', f.invoice_date)::date AS sales_month,
       f.retailer_id, f.brand_id, c.state_id,
       COUNT(*)::bigint AS record_count,
       SUM(f.units_sold)::bigint AS units_sold,
       SUM(f.total_sales)::numeric(22,4) AS total_sales,
       SUM(f.operating_profit)::numeric(22,4) AS operating_profit,
       SUM(f.total_sales)::numeric(22,4) / NULLIF(SUM(f.units_sold), 0) AS weighted_unit_price,
       SUM(f.operating_profit) / NULLIF(SUM(f.total_sales), 0) AS operating_margin
FROM sales.sale f
JOIN sales.city c ON c.city_id = f.city_id
GROUP BY 1,2,3,4
WITH DATA;
CREATE UNIQUE INDEX IF NOT EXISTS uq_mv_monthly_sales
ON sales.mv_monthly_sales(sales_month, retailer_id, brand_id, state_id);

-- Refresh after future staging loads:
-- REFRESH MATERIALIZED VIEW CONCURRENTLY sales.mv_monthly_sales;

-- Example: sales by beverage brand by calendar year (dashboard comparison).
-- SELECT beverage_brand, EXTRACT(YEAR FROM invoice_date)::int AS sales_year,
--        SUM(total_sales) AS total_sales, SUM(units_sold) AS units_sold,
--        SUM(operating_profit) AS operating_profit
-- FROM sales.v_sale_detail
-- GROUP BY 1,2 ORDER BY 1,2;

-- Quality checks after import:
-- SELECT COUNT(*) FROM sales.stage_sales;         -- expected 9648 for one load
-- SELECT COUNT(*) FROM sales.sale;                -- expected 9648
-- SELECT COUNT(*) FROM sales.retailer;            -- expected 6
-- SELECT COUNT(*) FROM sales.beverage_brand;      -- expected 6
-- SELECT COUNT(*) FROM sales.state;               -- expected 50
-- SELECT COUNT(*) FROM sales.v_sale_detail WHERE operating_margin IS NULL; -- 4 zero-sales rows
