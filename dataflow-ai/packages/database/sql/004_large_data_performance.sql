-- 004_large_data_performance.sql
-- Faster, safer reporting on large datasets.
--
-- 1. sales.mv_monthly_sales (a materialized view over ALL companies, refreshed in full after every
--    sales load) is replaced by sales.monthly_sales_agg, a table rebuilt per dataset inside the
--    load transaction. A load now costs O(rows of that dataset), not O(rows of every tenant), and
--    the monthly numbers change atomically with the facts.
-- 2. ds.try_numeric / ds.try_date become plain SQL functions (no plpgsql EXCEPTION block, which opens
--    a subtransaction per call). The planner inlines them into dashboard queries. Same results:
--    invalid input still returns NULL, never an error.
-- 3. Records paging on generic datasets reads (dataset_id, source_row_number) from an index instead
--    of sorting every row of the dataset.

-- ───────── 1. Per-dataset monthly aggregate ─────────
DROP VIEW IF EXISTS sales.v_monthly_sales;
DROP MATERIALIZED VIEW IF EXISTS sales.mv_monthly_sales;

CREATE TABLE IF NOT EXISTS sales.monthly_sales_agg (
    company_id          UUID,
    dataset_id          UUID NOT NULL,
    sales_month         DATE NOT NULL,
    retailer_id         INTEGER NOT NULL,
    brand_id            SMALLINT NOT NULL,
    state_id            SMALLINT NOT NULL,
    record_count        BIGINT NOT NULL,
    units_sold          BIGINT NOT NULL,
    total_sales         NUMERIC(22,4) NOT NULL,
    operating_profit    NUMERIC(22,4) NOT NULL,
    weighted_unit_price NUMERIC,
    operating_margin    NUMERIC
);
CREATE INDEX IF NOT EXISTS idx_monthly_sales_agg_dataset
    ON sales.monthly_sales_agg(dataset_id, sales_month);
CREATE INDEX IF NOT EXISTS idx_monthly_sales_agg_company
    ON sales.monthly_sales_agg(company_id, dataset_id);

-- Rebuilds the monthly aggregate of one dataset (or of every dataset when p_dataset_id is NULL).
-- Call it in the same transaction that changes sales.sale for that dataset.
CREATE OR REPLACE FUNCTION sales.rebuild_monthly_sales(p_dataset_id UUID) RETURNS BIGINT
LANGUAGE plpgsql AS $$
DECLARE n BIGINT;
BEGIN
  IF p_dataset_id IS NULL THEN
    DELETE FROM sales.monthly_sales_agg;
  ELSE
    DELETE FROM sales.monthly_sales_agg WHERE dataset_id = p_dataset_id;
  END IF;
  INSERT INTO sales.monthly_sales_agg
  SELECT f.company_id,
         f.dataset_id,
         DATE_TRUNC('month', f.invoice_date)::date,
         f.retailer_id, f.brand_id, c.state_id,
         COUNT(*)::bigint,
         SUM(f.units_sold)::bigint,
         SUM(f.total_sales)::numeric(22,4),
         SUM(f.operating_profit)::numeric(22,4),
         SUM(f.total_sales)::numeric(22,4) / NULLIF(SUM(f.units_sold), 0),
         SUM(f.operating_profit) / NULLIF(SUM(f.total_sales), 0)
  FROM sales.sale f
  JOIN sales.city c ON c.city_id = f.city_id
  WHERE p_dataset_id IS NULL OR f.dataset_id = p_dataset_id
  GROUP BY f.company_id, f.dataset_id, DATE_TRUNC('month', f.invoice_date), f.retailer_id, f.brand_id, c.state_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

SELECT sales.rebuild_monthly_sales(NULL);

CREATE VIEW sales.v_monthly_sales AS
SELECT m.company_id, m.dataset_id, m.sales_month, r.retailer_name AS retailer, b.brand_name AS beverage_brand,
       rg.region_name AS region, st.state_name AS state,
       m.record_count, m.units_sold, m.total_sales, m.operating_profit
FROM sales.monthly_sales_agg m
JOIN sales.retailer r       ON r.retailer_id = m.retailer_id
JOIN sales.beverage_brand b ON b.brand_id = m.brand_id
JOIN sales.state st         ON st.state_id = m.state_id
JOIN sales.region rg        ON rg.region_id = st.region_id;

-- ───────── 2. Inlinable safe casts ─────────
-- Exponent is capped at 3 digits so the cast itself can never overflow.
CREATE OR REPLACE FUNCTION ds.try_numeric(v TEXT) RETURNS NUMERIC
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN length(v) < 1000 AND v ~ '^\s*-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]{1,3})?\s*$' THEN v::numeric END
$$;

-- Accepts 'YYYY-MM-DD' (optionally followed by a time) and rejects impossible days such as
-- 2023-02-29, using only casts that cannot fail once the pattern matched.
CREATE OR REPLACE FUNCTION ds.try_date(v TEXT) RETURNS DATE
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN v ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])' AND left(v, 4) <> '0000' THEN
    CASE WHEN substr(v, 9, 2)::int <= CASE substr(v, 6, 2)::int
           WHEN 2 THEN CASE WHEN (left(v, 4)::int % 4 = 0 AND left(v, 4)::int % 100 <> 0) OR left(v, 4)::int % 400 = 0 THEN 29 ELSE 28 END
           WHEN 4 THEN 30 WHEN 6 THEN 30 WHEN 9 THEN 30 WHEN 11 THEN 30 ELSE 31 END
         THEN make_date(left(v, 4)::int, substr(v, 6, 2)::int, substr(v, 9, 2)::int) END
  END
$$;

-- ───────── 3. Generic dataset paging index ─────────
-- Replaces idx_ds_rows_dataset (dataset_id): the new index serves the same lookups and also the
-- default "ORDER BY source_row_number" of records pages and exports.
CREATE INDEX IF NOT EXISTS idx_ds_rows_dataset_rownum ON ds.dataset_rows(dataset_id, source_row_number);
DROP INDEX IF EXISTS ds.idx_ds_rows_dataset;
