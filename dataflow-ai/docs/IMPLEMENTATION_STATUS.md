# Implementation status — 17 Stitch screens

Legend: ✅ implemented and verified against the real backend · 🟡 implemented, with listed limitations ·
⛔ intentionally disabled in this release (visible with an explanation in the UI).

Verification legend: **E2E** = Playwright browser test (`tests/e2e/workflow.spec.ts`), **INT** = API integration test
(`tests/integration/api-e2e.test.ts`), **VIS** = screenshot capture (`tests/e2e/visual.spec.ts`), **TSC** = typecheck/build only.

| # | Stitch folder | Route | React page | Backend APIs | Main tables | Priority | Status | Verified |
|---|---|---|---|---|---|---|---|---|
| 1 | `user_dashboard_home` | `/app/overview` | `pages/user/OverviewPage.tsx` | `GET /me/overview`, `GET /uploads`, `POST /etl/jobs/:id/retry`, export | uploaded_files, datasets, etl_jobs, dashboards | P1 | ✅ | E2E, VIS |
| 2 | `upload_excel_file` | `/app/upload` | `pages/user/UploadPage.tsx` | `GET /uploads/limits`, `POST /uploads`, `GET /uploads/:id/sheets/:sheet/preview`, `POST /datasets` | uploaded_files, datasets, dataset_columns, data_quality_results, transformation_rules | P1 | ✅ | E2E, INT |
| 3 | `ai_data_analysis_and_validation` | `/app/analysis/:datasetId` | `pages/user/AnalysisPage.tsx` (+ folder) | `GET /datasets/:id`, `GET /datasets/:id/preview`, rules CRUD, `accept-all`, `POST /datasets/:id/etl` | datasets, dataset_columns, data_quality_results, transformation_rules | P1 | ✅ | E2E, INT |
| 4 | `automatic_etl_processing` | `/app/etl/:jobId` | `pages/user/EtlProcessingPage.tsx` (+ folder) | `GET /etl/jobs/:id`, `/logs?after=`, `/rejected`, `retry`, `cancel` | etl_jobs, etl_job_steps, etl_job_logs, rejected_records | P1 | ✅ | E2E, INT |
| 5 | `executive_sales_profit_analytics_dashboard` | `/app/dashboards/:id` | `pages/user/DashboardPage.tsx`, `components/dashboard/*` | `GET /dashboards/:id`, `POST /query`, `GET /filter-options`, `POST /records`, `GET /export`, permissions | dashboards, dashboard_widgets, widget_data_bindings, dashboard_filters, sales.* views | P1 | ✅ | E2E, INT |
| 6 | `admin_overview` | `/admin/overview` | `pages/admin/AdminOverviewPage.tsx` | `GET /admin/overview`, `GET /admin/health`, retry | users, datasets, etl_jobs, audit_logs, Redis heartbeats, BullMQ counts | P2 | ✅ | VIS, INT |
| 7 | `etl_pipeline_monitor` | `/admin/pipelines`, `/admin/pipelines/:jobId` | `pages/admin/PipelineMonitorPage.tsx` (React Flow DAG) | `GET /admin/pipeline`, `GET /etl/jobs?scope=all`, logs, rejected, retry, cancel | pipeline_definitions, etl_job_steps, etl_job_logs, rejected_records | P2 | ✅ (process termination ⛔) | E2E, VIS |
| 8 | `database_schema_management` | `/admin/schema` | `pages/admin/SchemaPage.tsx` (React Flow ER) | `GET /admin/schema`, snapshots + compare | pg_catalog (read-only), schema_snapshots | P2 | ✅ read-only (schema edits ⛔) | INT, VIS |
| 9 | `dashboard_management_admin_dashboard_builder` | `/admin/dashboard-builder[/:id]` | `pages/admin/DashboardBuilderPage.tsx` (react-grid-layout) | `GET/PUT /admin/dashboards/:id`, `publish`, `preview-widget` | dashboards, dashboard_widgets, widget_data_bindings, dashboard_filters | P2 | 🟡 | TSC, VIS |
| 10 | `user_management` | `/admin/users` | `pages/admin/UsersPage.tsx` | `GET/POST /admin/users`, `PATCH /admin/users/:id`, `/audit` | users, roles, sessions, audit_logs | P2 | ✅ (SSO/MFA ⛔) | INT, VIS |
| 11 | `system_settings_logs` | `/admin/settings` (`?tab=logs`) | `pages/admin/SettingsLogsPage.tsx` | `GET /admin/settings`, `PATCH /admin/settings/:key`, `/admin/health`, `/admin/logs` | system_settings, etl_job_logs, audit_logs | P2 | ✅ | VIS |
| 12 | `upload_history_file_staging` | `/app/history`, `/admin/upload-staging` | `pages/shared/UploadHistoryPage.tsx` | `GET /uploads`, preview, `GET /datasets/:id/quarantine`, retry/start ETL, `DELETE /uploads/:id` | uploaded_files, staging_metadata, rejected_records | P2 | ✅ (TTL cleanup / cloud sync ⛔) | VIS |
| 13 | `dashboard_templates_blueprint_gallery` | `/admin/templates` | `pages/admin/TemplatesPage.tsx` | `GET/POST/PATCH /admin/templates`, versions, publish | dashboard_templates, dashboard_template_versions | P2 | ✅ | E2E (edit + publish), INT |
| 14 | `ai_data_catalog_lineage_explorer` | `/admin/catalog` | `pages/admin/CatalogPage.tsx` (React Flow lineage) | `GET /admin/catalog/assets`, `/assets/:id`, `/lineage` | catalog_assets, catalog_columns, lineage_edges | P3 | ✅ recorded lineage only (manual registration / AI discovery ⛔) | INT, VIS |
| 15 | `schema_migration_impact_simulation` | `/admin/schema-migrations[/:id]` | `pages/admin/SchemaMigrationPage.tsx` | `GET/POST /admin/migrations`, `analyze`, `review`, `export.sql` | migration_proposals, dependency_checks, schema_snapshots | P3 | 🟡 analysis + approval (execution ⛔) | INT, VIS |
| 16 | `broken_widget_mapping_ast_patch_inspector` | `/admin/widget-patches[/:id]` | `pages/admin/WidgetPatchPage.tsx` | `GET /admin/widget-patches`, `/:id`, `validate`, `apply` | widget_data_bindings, migration_proposals | P3 | 🟡 metadata patches only (AI auto-fix ⛔) | INT, VIS |
| 17 | `materialized_view_ddl_diff_agg_retailer_margins_q3` | `/admin/materialized-views/:id` | `pages/admin/MaterializedViewPage.tsx` | `GET /admin/materialized-views[/:name]`, `POST /:name/diff` | pg_matviews (read-only), migration_proposals | P3 | 🟡 diff + read-only EXPLAIN (hot-swap ⛔) | INT, VIS |

Additional routes: `/login`, `/register`, `/unauthorized`, `/app/datasets` (My Datasets), `/app/dashboards`
(My Dashboards), `/app/settings` — all ✅.

## Company branding & exports

| Feature | Where | API | Verified |
| --- | --- | --- | --- |
| Company name **Nexora** (admin-editable `company.name`, default from `COMPANY_NAME`) | Sidebar workspace, header breadcrumb, admin portal title, sign-in page, browser title, PDF/Excel headers, export file names | `GET /branding` (public), `PATCH /admin/settings/company.name` | INT, E2E |
| Dataset export (curated rows as committed to PostgreSQL) — CSV, Excel (Data + About sheets) | My Datasets row menu | `GET /datasets/:id/export?format=csv\|xlsx` (owner/admin) | INT, E2E |
| Dashboard exports — PDF report, Excel workbook, CSV records, dashboard definition JSON | My Dashboards cards, dashboard Export menu, My Datasets row menu | `GET /dashboards/:id/export?format=pdf\|xlsx\|csv\|json` | INT, E2E |

All exports apply server-side authorization, neutralize spreadsheet formula injection and are audit-logged. The JSON
definition contains layout, widgets, bindings and filters only — no business data.

## Intentionally disabled / not yet available (visible in UI with reason)

| Feature | Where | Why |
| --- | --- | --- |
| Cloud imports (Google Drive / OneDrive / S3) | Upload, Upload History | No provider integration |
| AI insights, AI discovery, AI auto-fix/re-mapping | Dashboard, Catalog, Widget Patch, Templates | No AI service configured; all analysis is deterministic |
| Migration execution | Schema Migrations | Preview-only; approval recorded, SQL exported for change management |
| MV zero-downtime hot-swap | Materialized Views | Locking, dependency rebuild and rollback not verified |
| DB process termination | Pipeline Monitor | Requires a dedicated security design |
| Schema editing (new table / add column) | Database Schema | Read-only first release |
| SSO / MFA / invitations | User Management | Local Argon2id accounts only |
| Staging TTL cleanup, cold archive | Upload History | Not implemented |
| Pause ETL | ETL Processing | Worker supports cancel-before-commit, not pause |
| Profile edit / password change | User Settings | Not implemented |
| Maintenance mode | Admin Overview | Not implemented |

## Known limitations / outstanding work

1. **Large files**: parsing is in-memory in the API/worker (SheetJS). Default limit is 50 MB / 500k rows
   (configurable). Only the ~2.4k-row sample and the integration fixtures are tested — the 250 MB figure in the design is
   **not** claimed as supported. Streaming parsing would be needed for very large workbooks.
2. **Original reference workbook** (`Sale Dashboard Report .xlsx`, 9,648 rows) was not present on this machine; a
   synthetic workbook with the same layout and fields is generated by `tests/fixtures/generate-sample.ts`.
3. **Your local PostgreSQL** at `localhost:5432` rejected `root/root`; the stack therefore runs its own PostgreSQL 16
   (Docker, port 5440) with database `sale_etl_db`, user `root`/`root`, schema `sales`. Point the env vars at your server
   to use it instead.
4. KPI deltas are shown only when a preceding period of equal length exists within the data (no fabricated deltas).
5. Saving a dashboard in the builder resets it to DRAFT until published again.
6. Builder canvas drag/resize and some advanced admin screens are verified by typecheck, build and screenshot capture
   rather than interaction tests.
7. Records endpoint has no free-text search; filter-option lists are not cross-filtered.
8. Docker images (`docker/*.Dockerfile`) are provided; the verified run used `docker compose up postgres redis` + npm.
