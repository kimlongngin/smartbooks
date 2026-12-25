# Architecture

```mermaid
flowchart LR
  B[Browser - React SPA] -->|/api/v1 cookie session + CSRF| A[Express API]
  A -->|Prisma| APP[(PostgreSQL schema app)]
  A -->|read-only role dataflow_reader| BIZ[(schemas sales / ds)]
  A -->|enqueue| R[(Redis / BullMQ)]
  R --> W[ETL Worker]
  W -->|owner role, transactions| BIZ
  W -->|Prisma| APP
  W -->|heartbeat keys| R
```

## Data stores

| Schema | Owner | Purpose |
| --- | --- | --- |
| `app` | Prisma migrations | Identity, sessions, audit, uploads, datasets, columns, quality results, rules, staging metadata, ETL jobs/steps/logs, rejected records, pipeline definitions, dashboards, widgets, bindings, filters, permissions, templates + versions, catalog assets/columns, lineage edges, schema snapshots, migration proposals, dependency checks, system settings |
| `sales` | `packages/database/sql/001_sales_3nf.sql` | Beverage-sales 3NF model adapted from the provided `postgresql_sales_3nf_hybrid.sql`: `stage_sales` (raw text staging), `region`, `state`, `city`, `retailer`, `beverage_brand`, `sale`; `v_sale_detail` view; `mv_monthly_sales` materialized view; `v_monthly_sales` view |
| `ds` | `packages/database/sql/002_generic_datasets.sql` | Metadata-driven generic storage: `stage_rows` (raw), `dataset_rows` (typed JSONB), safe cast functions `try_numeric`, `try_date` |

Changes vs. the reference SQL: every staging/fact row carries `dataset_id`/`dataset_version_id` (per-dataset isolation and
idempotent replacement), staging keeps the original sheet row number, the MV is keyed by `dataset_id`. The source
`Retailer ID` is stored only as `sale.source_retailer_id` — retailers use surrogate keys (it is not unique in the source).

The restricted role `dataflow_reader` (created by `docker/postgres/init`) has `SELECT` on `sales`/`ds` only,
`default_transaction_read_only=on` and `statement_timeout=15s`. All dashboard/widget queries and MV dry-runs use it.

## ETL pipeline

| Stage | Weight | What happens |
| --- | --- | --- |
| UPLOAD | 5 | Stored file sha256 re-verified |
| EXTRACT | 25 | Sheet parsed (cached values only, no formulas/macros), raw values written to staging; header must match the profiled columns |
| PROFILE | 15 | Full-data profiling; findings persisted per version |
| TRANSFORM | 20 | Only ACCEPTED rules applied (`applyRules`, same code as the preview); rejections quarantined |
| LOAD | 30 | One transaction: advisory lock, delete dataset rows, upsert dimensions, insert facts; commit; then `REFRESH MATERIALIZED VIEW CONCURRENTLY`, purge superseded staging |
| DASHBOARD | 5 | Template (current published version) → widgets/bindings/filters persisted; lineage recorded |

Progress = Σ weights of completed stages + weight(current) × rowsDone/rowsTotal (never timer-based).
Each run creates a new `dataset_version`; the load replaces the dataset's rows atomically, so retries are idempotent.
Cancellation is honoured between batches/stages up to the LOAD commit. The dashboard is generated only after commit.

Rows that cannot satisfy the 3NF model (missing required values, non-ISO dates without DATE_STANDARDIZE, formatted
numeric text without CAST, negative values, `|total − price × units| > 0.02`, state mapped to a different region) are
quarantined in `app.rejected_records` with the reason — never coerced.

## Profiling & quality score

Type inference: a type wins when ≥95% of non-null values parse as it (date > number > boolean > string). Null tokens:
empty, `null`, `n/a`, `na`, `none`, `-`, `--`, `#n/a`.

```
completeness = 1 − null cells / total cells
validity     = 1 − invalid cells / non-null cells
uniqueness   = 1 − exact duplicate rows / rows
consistency  = 1 − rows failing cross-field checks / rows checked      (sales: total = price × units, non-negative)
score        = 100 × (0.35·completeness + 0.35·validity + 0.15·uniqueness + 0.15·consistency)
```

Classification: header synonyms + type compatibility for the 10 required sales fields. All matched → `beverage_sales`
(3NF load + Executive Sales template); otherwise `generic` (JSONB storage + Generic Overview template). Confidence =
matched required / 10.

## Dashboard engine

Widget bindings store a structured query `{kind, metrics[], dimension, limit, sort}`. Metrics/dimensions are resolved
from fixed whitelists (`SALES_METRICS`, `SALES_DIMENSIONS`) or, for generic datasets, from the dataset's column list
with JSON keys passed as bind parameters. No user text is ever concatenated into SQL. The monthly materialized view is
used automatically when a query is exactly answerable from it (no city filter, month-aligned dates); otherwise the
detail view is used. KPI deltas compare with the immediately preceding period of equal length when it exists.

## Security

- Argon2id password hashing; HttpOnly `SameSite=Lax` session cookie (sha256-hashed token in DB), configurable `Secure`.
- CSRF: Origin allow-list for every state-changing request + double-submit `X-CSRF-Token` bound to the session.
- RBAC (`USER`, `ADMIN`) enforced server-side; datasets/jobs/files owner-scoped (404 for others); dashboards
  owner/admin or explicit `dashboard_permissions` (published only).
- Upload validation: extension allow-list, magic-byte signature, size limit (env hard limit, setting can only lower),
  random stored filename, no formula evaluation, no VBA.
- Exports: CSV/XLSX cells starting with `= + - @ \t \r` are prefixed with `'`.
- Rate limiting on auth endpoints, Helmet headers, audit log for auth, uploads, rules, ETL, exports, sharing,
  admin changes. Secrets only in environment variables and never returned by the API.
- Admin SQL tooling is preview-only: migration analysis is static + catalog based; MV dry-runs use `EXPLAIN` in a
  READ ONLY transaction under the restricted role; widget patches change metadata only after validation and explicit
  confirmation. No arbitrary SQL execution endpoint exists.
