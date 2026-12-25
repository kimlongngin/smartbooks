-- 002_generic_datasets.sql
-- Metadata-driven storage for arbitrary spreadsheets (no fixed business schema is forced).
-- Column definitions live in app.dataset_columns; values are stored as typed JSONB
-- (numbers as JSON numbers, dates as ISO 'YYYY-MM-DD' strings, text as strings).

CREATE SCHEMA IF NOT EXISTS ds;

-- Raw landing rows: exactly the extracted cell values (as text), before transformation.
CREATE TABLE IF NOT EXISTS ds.stage_rows (
    stage_row_id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    dataset_id         UUID NOT NULL,
    dataset_version_id UUID NOT NULL,
    source_row_number  INTEGER NOT NULL,
    raw                JSONB NOT NULL,
    loaded_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_ds_stage_version_row UNIQUE (dataset_version_id, source_row_number)
);
CREATE INDEX IF NOT EXISTS idx_ds_stage_dataset ON ds.stage_rows(dataset_id);

-- Curated rows after transformation; the reporting layer reads from here.
CREATE TABLE IF NOT EXISTS ds.dataset_rows (
    row_id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    dataset_id         UUID NOT NULL,
    dataset_version_id UUID NOT NULL,
    source_row_number  INTEGER NOT NULL,
    data               JSONB NOT NULL,
    CONSTRAINT uq_ds_rows_version_row UNIQUE (dataset_version_id, source_row_number)
);
CREATE INDEX IF NOT EXISTS idx_ds_rows_dataset ON ds.dataset_rows(dataset_id);

-- Safe casts used by the reporting layer: invalid values become NULL instead of failing queries.
CREATE OR REPLACE FUNCTION ds.try_numeric(v TEXT) RETURNS NUMERIC
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
BEGIN
  IF v IS NULL OR v !~ '^\s*-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?\s*$' THEN RETURN NULL; END IF;
  RETURN v::numeric;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION ds.try_date(v TEXT) RETURNS DATE
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
BEGIN
  IF v IS NULL OR v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN RETURN NULL; END IF;
  RETURN substr(v, 1, 10)::date;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;
