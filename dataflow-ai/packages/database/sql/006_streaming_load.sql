-- 006_streaming_load.sql
-- Load tables for streamed (large-file) imports.
--
-- A streamed import writes its validated rows here with COPY, chunk by chunk, keyed by the
-- dataset version. Nothing here is visible to dashboards. Publication then moves the rows into
-- sales.sale / ds.dataset_rows in one short transaction, so a failed, cancelled or half-written
-- import never exposes partial business data, and a re-run starts from a clean version.
--
-- UNLOGGED: no WAL for transient rows (several times faster to write). After a database crash the
-- tables come back empty, which only means an unfinished import must be re-run.
-- Schema "etl" is not granted to the dashboard reader role.

CREATE SCHEMA IF NOT EXISTS etl;

CREATE UNLOGGED TABLE IF NOT EXISTS etl.load_sale (
    dataset_version_id  UUID NOT NULL,
    source_row_number   INTEGER NOT NULL,
    retailer            TEXT NOT NULL,
    retailer_source_id  BIGINT,
    invoice_date        DATE NOT NULL,
    region              TEXT NOT NULL,
    state               TEXT NOT NULL,
    city                TEXT NOT NULL,
    brand               TEXT NOT NULL,
    price_per_unit      NUMERIC(18,4) NOT NULL,
    units_sold          INTEGER NOT NULL,
    total_sales         NUMERIC(20,4) NOT NULL,
    operating_profit    NUMERIC(20,4) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_load_sale_version ON etl.load_sale (dataset_version_id, source_row_number);

CREATE UNLOGGED TABLE IF NOT EXISTS etl.load_rows (
    dataset_version_id  UUID NOT NULL,
    source_row_number   INTEGER NOT NULL,
    data                JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_load_rows_version ON etl.load_rows (dataset_version_id);

REVOKE ALL ON SCHEMA etl FROM PUBLIC;
