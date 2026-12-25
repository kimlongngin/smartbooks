#!/bin/sh
# Runs once on first container start (docker-entrypoint-initdb.d).
# - app   : application metadata (Prisma-managed)
# - sales : normalized 3NF business data for the recognized beverage-sales domain
# - ds    : metadata-driven generic dataset storage for arbitrary spreadsheets
# - dataflow_reader : restricted role used by dashboard queries (SELECT on business schemas only)
set -e
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  CREATE SCHEMA IF NOT EXISTS app;
  CREATE SCHEMA IF NOT EXISTS sales;
  CREATE SCHEMA IF NOT EXISTS ds;
  DO \$\$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dataflow_reader') THEN
      CREATE ROLE dataflow_reader LOGIN PASSWORD '${READER_PASSWORD:-reader_change_me}';
    END IF;
  END \$\$;
  REVOKE ALL ON SCHEMA app FROM dataflow_reader;
  GRANT USAGE ON SCHEMA sales, ds TO dataflow_reader;
  ALTER DEFAULT PRIVILEGES IN SCHEMA sales GRANT SELECT ON TABLES TO dataflow_reader;
  ALTER DEFAULT PRIVILEGES IN SCHEMA ds GRANT SELECT ON TABLES TO dataflow_reader;
  ALTER ROLE dataflow_reader SET statement_timeout = '15s';
  ALTER ROLE dataflow_reader SET default_transaction_read_only = on;
EOSQL
