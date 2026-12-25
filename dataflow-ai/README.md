# DataFlow AI

Excel/CSV → profiling & validation → transformation → PostgreSQL (3NF or generic storage) → reporting views →
automatically generated dashboards. The UI is a faithful React implementation of the Google Stitch design kept in
[`stitch_reference/`](stitch_reference/).

> **No AI service is configured.** Profiling, dataset classification and transformation suggestions are deterministic
> and rule-based (documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)). The UI labels them accordingly.

## Monorepo

```
apps/web               React 18 + TypeScript + Vite + Tailwind (Stitch tokens) + TanStack Query/Table + Recharts + React Flow
apps/api               Express REST API (/api/v1), Zod validation, Pino logging, OpenAPI at /api/v1/docs
apps/worker            BullMQ ETL worker (Redis), persisted job/step state, heartbeats
packages/database      Prisma schema + migrations (schema "app"), business SQL (schemas "sales", "ds"), seed
packages/shared        Shared constants/types/Zod schemas (stages, rule params, filters, export sanitizer)
packages/etl-engine    Parsing (SheetJS), profiling, classification, rule suggestion, transformation, loaders
packages/dashboard-engine  Templates, dashboard generation, safe parameterized query builder
stitch_reference/      Original Stitch screens (code.html + screen.png) and DESIGN.md
tests/unit             Engine unit tests (Vitest)
tests/integration      Full API + worker + PostgreSQL integration test (Vitest)
tests/e2e              Playwright browser tests
tests/fixtures         Synthetic sample workbooks (+ generator and expected aggregates)
docs/                  Architecture, implementation status matrix, API notes, reference SQL
```

## Quick start (local development)

Requirements: Node 20+ (tested with 21.4), Docker.

```sh
cp .env.example .env                       # adjust if needed
docker compose up -d postgres redis        # PostgreSQL 16 on :5440 (db sale_etl_db, user root/root), Redis on :6380
npm install
npm run db:generate
set -a && . ./.env && set +a
npm run db:migrate                         # Prisma migrations (schema app) + business SQL (schemas sales, ds) + reader grants
npm run db:seed                            # roles, admin/user accounts, pipeline definition, dashboard templates, settings
npm run sample:generate                    # writes tests/fixtures/*.xlsx|csv (synthetic)

npm run dev:api      # http://localhost:4000  (OpenAPI UI: /api/v1/docs)
npm run dev:worker   # BullMQ ETL worker
npm run dev:web      # http://localhost:5173
```

Seed accounts (development only — change them): `admin@dataflow.local / Admin#12345`, `user@dataflow.local / User#12345`.

### Full stack in Docker

```sh
cp .env.example .env
docker compose --profile app up -d --build     # postgres, redis, migrate+seed, api, worker, web (http://localhost:8088)
```

### Using your own PostgreSQL

The requested database is `sale_etl_db`, user `root`, password `root`, business schema `sales`. Compose creates exactly
that. To use an existing server instead, point `DATABASE_URL` (append `?schema=app`), `BUSINESS_DATABASE_URL` and
optionally `READER_DATABASE_URL` at it and run `npm run db:migrate && npm run db:seed`. Application metadata is isolated
in schema `app`; business data lives in `sales` (3NF) and `ds` (generic datasets).

## Tests

```sh
npm test                         # unit + integration (integration needs API + worker + DB + Redis running)
npx vitest run tests/unit        # engine unit tests only
npm run test:e2e                 # Playwright (needs API, worker and web dev server running)
```

## Workflow

1. **Upload** XLSX/XLS/CSV (signature-checked, size-limited, stored under a random server-side name).
2. **Select sheet**; header row is auto-detected (report-style workbooks with title rows are supported); preview rows.
3. **Analyze**: deterministic profiling (types, nulls, duplicates, invalid dates, numeric text, keys, cross-field checks),
   quality score with a documented formula, dataset classification (beverage sales vs generic).
4. **Review rules**: suggested TRIM / CAST / DATE_STANDARDIZE / NULL_HANDLING / CATEGORICAL_NORMALIZE / VALIDATE /
   DEDUPLICATE, plus user rules (RENAME, DERIVED…). Nothing is applied until accepted; financial/sensitive rules need
   explicit acceptance. Before/after preview uses the same code path as the worker.
5. **ETL** (BullMQ): Upload verification → Extract to staging → Profile & validate → Transform (quarantine) →
   PostgreSQL load in one transaction (idempotent replace) → materialized view refresh → dashboard generation.
   Progress is computed from real row counters and stage weights.
6. **Dashboard**: generated from a versioned template (Executive Sales & Profit for recognized data, Generic Overview
   otherwise). All numbers are PostgreSQL aggregations; filters, drill-down, pagination, CSV/XLSX/PDF export.

7. **Export**: curated dataset rows (CSV / Excel) from *My Datasets*; dashboards as PDF, Excel, CSV or a portable
   JSON definition from *My Dashboards* or the dashboard itself. Files are branded with the company name
   (**Nexora** by default — change it in *Admin → System Settings → Company Name* or via `COMPANY_NAME`).

See [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) for the 17-screen status matrix and known gaps.
