# Multi-Company Architecture & Impact Assessment

## 1. Impact Assessment (Existing Codebase Changes)

| Layer | Files / Tables Modified or Added | Purpose |
| --- | --- | --- |
| **Shared Schemas & RBAC** | `packages/shared/src/index.ts` | Company roles (`OWNER > ADMIN > MEMBER > VIEWER`), status enums, Zod schemas (`createCompanySchema`, `updateCompanySchema`, `inviteMemberSchema`, `updateMemberSchema`), locale/currency constants. |
| **PostgreSQL Metadata (`app`)** | `packages/database/prisma/schema.prisma`, migration `20261122120500_multi_company_tenancy` | Added `companies`, `company_members`, `company_invitations`, `user_preferences`; added `company_id` FK & indexes to `uploaded_files`, `datasets`, `etl_jobs`, `dashboards`, `dashboard_templates` (nullable for global vs company-specific), `audit_logs`, `catalog_assets`. |
| **PostgreSQL Business (`sales`, `ds`)** | `packages/database/sql/003_company_tenancy.sql` | Added `company_id` + indexes to `sales.stage_sales`, `sales.sale`, `ds.stage_rows`, `ds.dataset_rows`; updated `sales.v_sale_detail`, `sales.mv_monthly_sales`, `sales.v_monthly_sales`; enabled defense-in-depth PostgreSQL RLS policies. |
| **Legacy Backfill & Seed** | `packages/database/src/backfill-companies.ts`, `packages/database/src/seed.ts` | Audited, owner-grouped backfill (never blindly assigns legacy records to one company) + default `Nexora` workspace for seeded accounts. |
| **ETL & Dashboard Engines** | `packages/etl-engine/src/load.ts`, `packages/dashboard-engine/src/query.ts` | Persists `company_id` in staging/fact/generic loaders and filters all dashboard KPI, series, record, and filter-option SQL queries by `company_id`. |
| **ETL Worker** | `apps/worker/src/index.ts`, `apps/worker/src/pipeline.ts`, `apps/worker/src/lineage.ts` | Validates `expectedCompanyId === job.companyId === dataset.companyId === file.companyId` before executing; propagates `companyId` to generated dashboards and `catalog_assets`. |
| **Backend API & Middleware** | `apps/api/src/middleware/company.ts`, `apps/api/src/middleware/auth.ts`, `apps/api/src/routes/companies.ts`, `apps/api/src/routes/me.ts`, `uploads.ts`, `datasets.ts`, `etl.ts`, `dashboards.ts`, `admin/core.ts`, `auth.ts`, `app.ts` | Server-side active company resolution & RBAC; company CRUD, idempotent creation, logo upload/stream, expiring-token invitations, ownership transfer, soft-archive; company-scoped upload storage (`storage/uploads/<companyId>/`), tenant-scoped workbook cache keys, BullMQ `companyId` payload, and platform admin multi-company telemetry. |
| **Frontend State & Shell** | `apps/web/src/lib/queryClient.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/stores/index.ts`, `apps/web/src/components/CompanySelector.tsx`, `apps/web/src/components/shells.tsx` | Active company store (`useCompany`), `X-Company-Id` header injection, preference persistence (`PATCH /me/preferences`), stale TanStack Query cache clearing on switch, interactive Company Selector in `UserShell`. |
| **Frontend Company Screens** | `apps/web/src/pages/company/CompaniesPage.tsx`, `CreateCompanyPage.tsx`, `CompanyOverviewPage.tsx`, `CompanyProfilePage.tsx`, `CompanyMembersPage.tsx`, `CompanySettingsPage.tsx`, `AcceptInvitationPage.tsx`, `AdminOverviewPage.tsx` | Full multi-company UI: gallery, 4-step onboarding wizard, company overview, profile view/edit + logo upload, members/invitations/ownership transfer, settings/archive, invitation acceptance, and Admin multi-company usage table. |

## 2. Company Role Permissions

| Capability | Owner | Admin | Member | Viewer |
| --- | :---: | :---: | :---: | :---: |
| View dashboards & export reports | Yes | Yes | Yes | Yes |
| Upload files, profile datasets, edit rules, run ETL | Yes | Yes | Yes | No |
| View sensitive registration / tax numbers | Yes | Yes | No (masked) | No (masked) |
| Edit company profile & upload logo | Yes | Yes | No | No |
| Invite / revoke / manage members | Yes | Yes (non-admin) | No | No |
| Transfer ownership / archive company | Yes | No | No | No |

Global platform `ADMIN` users retain audited oversight across all companies via `/api/v1/admin/overview` and `/api/v1/admin/companies`.
