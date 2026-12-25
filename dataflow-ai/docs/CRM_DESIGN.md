# Nexora Smart CRM — audit, design and delivery plan

Status: **Phase 1–3 implemented** (Customer 360°, leads, pipeline, quotations → orders, activities, tasks, collection
follow-ups) plus the Social-CRM bridge "Sales Inbox conversation → lead". Phases 4b–6 are designed below and not built yet.

Principle: one customer has **one relationship history**. The CRM adds relationship records (leads, opportunities,
quotations, activities, tasks) around the existing `customers`, `sales_orders`, `commerce_payments` and
`generated_documents` tables. It never copies orders, invoices or payments, and never posts to the ledger itself.

---

## 1. Gap analysis (audited 2026-11-28)

| Area | What exists | Gap | Resolution |
| --- | --- | --- | --- |
| Customers | `app.customers` (name, phone, email, address, `customer_type`, notes); `GET/POST /commerce/customers` with spend/outstanding | No Khmer name, party type, owner, tags, lead source, consent, language, duplicate handling, contacts per business | **Extend `customers`** with CRM columns (no new customer table); add `crm_contacts` for people at a business |
| Leads | Sales Inbox `sales_conversations` (status NEW/REPLIED/WAITING/WON/LOST) — a chat thread, not a qualified lead | No lead entity, no lead from manual/Smart Form/CSV/referral, no qualification | New `crm_leads`; conversation → lead bridge (idempotent) |
| Pipeline | none | No opportunities, stages, probability, loss reasons | New `crm_pipeline_stages`, `crm_opportunities` |
| Quotations | none. `PENDING` sales orders already count toward *ordered revenue* in `computeCommerceAnalytics` | A quotation stored as an order would inflate sales | New `crm_quotations`; only acceptance creates a `sales_orders` row |
| Order creation | Inline in `POST /commerce/orders` (totals, discount limits, stock, invoice) | Not reusable; a `customerId` from another company was not rejected | **Extracted** to `lib/salesOrderService.ts#createSalesOrder`; both the commerce route and CRM call it. It now rejects a `customerId` that is not in the active company (400) |
| Documents | Document Studio presets (INVOICE, POS_RECEIPT…), `GET /documents/:id/pdf` | No quotation template | Quotation PDF = `generated_documents` row (`doc_type = QUOTATION`) built from the company's published INVOICE layout with a quotation header — rendered by the existing PDF endpoint |
| Assignment | `sales_teams` / `sales_team_members` (round-robin / least-busy for inbox threads) | Not available to other records | CRM reuses the same teams for lead routing |
| Activities / tasks | none (audit log only) | No timeline, no follow-ups, no overdue | New `crm_activities`, `crm_tasks` |
| Notifications | Only `subscription_notifications` (billing) | **No general in-app/email notification service** | Overdue/due-today counts are surfaced in the CRM UI. Push/email notifications are an open gap |
| Automation | `automation_rules` + `integration_events` (idempotency key per company) | No CRM triggers | Phase 6 reuses these tables; Phase 1–3 actions are already idempotent by unique keys |
| RBAC | Company role + per-module level NONE/READ/WRITE/APPROVE + `canExportData` | No CRM module, no record-level scoping | New module `crm` (depends on `sales_commerce`); record scope rules in §5 |
| Subscription | `subscription_feature_modules`, `workspace_module_entitlements`, read-only grace on expiry | — | `crm` added to the catalog (trial-eligible, in `free_trial`, `sme_growth`, `enterprise`) |
| Service cases, segments, campaigns | none | — | Phase 5–6 (designed, not built) |

## 2. Reusable component inventory

| Component | Location | Used by CRM for |
| --- | --- | --- |
| `resolveActiveCompany`, `assertCompanyRole` | `apps/api/src/middleware/company.ts` | Company isolation on every CRM query |
| `requireModuleGuard('crm')`, `resolveMemberModulePermission` | `apps/api/src/lib/entitlements.ts` | Subscription + member permission; READ on expired plans |
| `createSalesOrder` (extracted) | `apps/api/src/lib/salesOrderService.ts` | Quotation acceptance → order (discount limits, stock, invoice, ledger posting unchanged) |
| `computeOrderTotals` | `apps/api/src/lib/salesDiscountEngine.ts` | Quotation totals use the same maths as orders |
| `nextDocumentNumber`, `ensureWorkspaceDocumentPresets`, `/documents/:id/pdf` | Document Studio | Quotation numbers `QT-…` and PDFs |
| `normalizePhone` | `apps/api/src/lib/salesInboxEngine.ts` | Duplicate matching |
| `sales_teams`, `sales_team_members` | Sales Inbox | Lead routing and manager scope |
| `sales_conversations` | Sales Inbox | Social inquiry → lead, timeline |
| `audit()` | `apps/api/src/lib/core.ts` | Security audit for merges, reassignments, exports |
| `UserShell`, `AdminHero`, `nexora-lang` toggle | web | Same visual language, EN/ខ្មែរ |

## 3. Data model and migration

Migration: `packages/database/prisma/migrations/20261128010000_smart_crm/migration.sql` (additive only; no data rewritten).

**Extended `customers`**: `name_km`, `party_type` (INDIVIDUAL | BUSINESS), `status` (ACTIVE | INACTIVE | MERGED),
`merged_into_id`, `phone_normalized`, `email_normalized`, `lead_source`, `owner_user_id`, `owner_user_name`, `team_id`,
`tags` (jsonb), `preferred_language`, `consent_marketing`, `consent_updated_at`, `preferred_channel`, `credit_terms_days`,
`source_system`, `source_ref`. Indexes on `(company_id, phone_normalized)`, `(company_id, email_normalized)`,
`(company_id, owner_user_id)`.

| New table | Key columns | Uniqueness / idempotency |
| --- | --- | --- |
| `crm_contacts` | customer_id, name, name_km, job_title, phone, email, is_primary | — |
| `crm_pipeline_stages` | name, name_km, sort_order, probability_pct, kind OPEN/WON/LOST, requirement NONE/QUOTATION/OUTCOME/LOSS_REASON | (company_id, name) |
| `crm_leads` | name, name_km, company_name, phone(+normalized), email(+normalized), source, source_ref, status NEW/CONTACTED/QUALIFIED/DISQUALIFIED, interest, estimated_value, owner, team, customer_id (match), opportunity_id (conversion), conversation_id, consent_marketing, first_contacted_at | (company_id, source, source_ref) — webhook/import replay is a no-op |
| `crm_opportunities` | title, customer_id, lead_id, stage_id, value, currency, expected_close_date, probability_pct (stage snapshot), owner, team, products (jsonb lines), source, source_campaign, next_follow_up_at, loss_reason, outcome_note, order_id, won_at, lost_at | (company_id, lead_id) — a lead converts once |
| `crm_quotations` | quote_number, opportunity_id, customer_id, status DRAFT/SENT/ACCEPTED/REJECTED/EXPIRED, items (jsonb), subtotal, tax, grand_total, valid_until, document_id, order_id | (company_id, quote_number); `order_id` unique — one order per quotation |
| `crm_activities` | type (NOTE/CALL/MEETING/EMAIL/MESSAGE/STAGE_CHANGE/STATUS_CHANGE/ASSIGNMENT/QUOTATION/ORDER/MERGE/SYSTEM), customer_id, lead_id, opportunity_id, body, meta, actor | append-only |
| `crm_tasks` | type (FOLLOW_UP/CALL/QUOTATION_FOLLOW_UP/PAYMENT_COLLECTION/SERVICE_FOLLOW_UP/OTHER), title, due_at, priority, status OPEN/DONE/CANCELLED, owner, related ids, idempotency_key | (company_id, idempotency_key) |

Every table carries `company_id` (FK → companies, cascade), audit columns, and indexes led by `company_id`.
Customer 360° timeline is **composed at read time** from `crm_activities` + `sales_orders` + `commerce_payments` +
`generated_documents` + `sales_conversations` — nothing is duplicated.

Planned (Phase 4b–6): `crm_customer_cases`, `crm_customer_segments`, `crm_campaign_attributions`; automation reuses
`automation_rules` / `integration_events`.

## 4. Workflows

```
Lead (NEW) ──contact──▶ CONTACTED ──qualify──▶ QUALIFIED ──convert──▶ Opportunity
   │                                              │                        │
   └──────────────── disqualify (reason) ◀────────┘                        ▼
                                                     Quotation DRAFT → SENT → ACCEPTED
                                                                                │ createSalesOrder()
                                                                                ▼
                                    Sales Order → Invoice (Document Studio) → Payments → Fulfilment
                                                (existing Sales & Commerce, unchanged)
```

Rules enforced by the API:

1. **A lead never becomes a sale automatically.** Conversion creates an opportunity only; an order exists only after a
   quotation is accepted (or a salesperson creates one in Sales & Commerce).
2. **Duplicate matching**: on lead creation the normalised phone / email is matched to an existing customer
   (`customer_id` set, `matchedExisting: true`) and to open leads (409 with the existing lead unless `allowDuplicate`).
   Conversion reuses the matched customer instead of creating one.
3. **Stage requirements**: stage `requirement` is checked on move — `QUOTATION` needs a non-rejected quotation,
   `OUTCOME` (Won) needs a linked order or an outcome note, `LOSS_REASON` (Lost) needs a reason. Every move writes a
   `STAGE_CHANGE` activity. Won value is **not revenue**.
4. **Quotation acceptance is idempotent**: the quotation row is locked (`SELECT … FOR UPDATE`) and `order_id` is unique.
   A second accept returns the same order. The opportunity is linked to the order and moved to the Won stage.
5. **Payments stay in Sales & Commerce.** CRM shows outstanding = Σ(grand_total − paid_amount) of active orders.
   `POST /crm/tasks/generate-collections` creates one `PAYMENT_COLLECTION` task per order with a balance older than N
   days (key `collect:<orderId>`), so reruns never duplicate tasks or touch payments.
6. **Merge** (APPROVE): moves orders, leads, opportunities, quotations, tasks, activities and contacts from the
   duplicate to the surviving customer, marks the duplicate `MERGED` (`merged_into_id`), never deletes. Order amounts,
   invoices and journals are not changed; only the `customer_id` link moves. Audited.
7. **Social inquiry → lead**: `POST /crm/leads/from-conversation/:id` (key `source = SALES_INBOX`, `source_ref =
   conversation id`). Nothing is sent to Meta; replies still go through the Sales Inbox.

### KPI formulas (CRM Overview, filtered by date range / salesperson / team)

| KPI | Formula |
| --- | --- |
| New leads | count(leads created in range) |
| Lead conversion rate | count(leads created in range with `opportunity_id`) ÷ new leads |
| Open pipeline | Σ value of opportunities in OPEN stages |
| Weighted pipeline | Σ value × stage probability ÷ 100 over OPEN opportunities |
| Won / Lost | count and Σ value of opportunities with `won_at` / `lost_at` in range |
| Win rate | won ÷ (won + lost), in range |
| CRM-attributed orders | Σ grand_total of non-cancelled orders linked to a won opportunity in range (**not** revenue) |
| Cash collected on those orders | Σ paid_amount of the same orders |
| Average first response | mean(first_contacted_at − created_at) of leads contacted in range |
| Overdue tasks | count(OPEN tasks with due_at < now) |

Pipeline value, attributed orders, invoiced sales, recognised revenue (Accounting) and cash collected are separate
numbers and are never added together.

## 5. RBAC and subscription plan

Module code **`crm`** (depends on `sales_commerce`). Member levels map to CRM roles:

| CRM role | How it is granted | Can |
| --- | --- | --- |
| Salesperson | `crm: WRITE` | Own leads/opportunities/tasks/customers + records of teams they lead; create leads, log activities, quotations |
| Sales Manager | `crm: APPROVE`, or `LEAD`/`MANAGER` in a sales team (team scope) | Everything in scope, reassign, accept quotations for others, merge customers |
| Customer Support | `crm: READ` (read-only) or `crm: WRITE` to work tasks | READ: view records in scope. WRITE is needed to log activities or complete tasks (the module guard blocks every write for READ) |
| CRM Administrator | company ADMIN | Pipeline stage configuration, all records |
| Company Owner | company OWNER | All |
| Finance | `accounting_finance: READ+` | Sees balances/payment figures in CRM |

Record scope (`scopeWhere` in `crmEngine.ts`): ADMIN/OWNER/platform admin/`APPROVE` → all; otherwise
`owner_user_id = me` OR `team_id ∈ teams I lead/manage`. Out-of-scope records answer **404** (no existence leak).
Financial fields (lifetime value, outstanding, payments) are returned only to members with `crm: APPROVE`,
`accounting_finance: READ+` or company ADMIN; others get `null` and `financialsHidden: true`.
CSV export requires `canExportData` or company ADMIN. Expired subscriptions: GET stays available in the read-only
grace window; writes return 402 (existing guard).

Usage/seat limits: CRM uses existing company seats. Per-module usage quotas (e.g. leads/month) are not implemented yet.

## 6. Acceptance tests

Automated in `tests/integration/crm.test.ts`:

| # | Scenario | Covered |
| --- | --- | --- |
| 1 | Manual lead → qualify → opportunity → quotation → accept → sales order (+ invoice), idempotent accept | ✅ |
| 2 | Sales Inbox conversation → lead (idempotent) → assignment | ✅ |
| 3 | Customer purchase appears in Customer 360° summary and timeline | ✅ |
| 4 | Partial payment → outstanding in 360°; collection task generated once | ✅ |
| 5 | Customer return → refund & inventory adjustment | ⏳ Phase 5 |
| 6 | Duplicate lead / customer matching, merge keeps orders | ✅ |
| 7 | Salesperson cannot see another salesperson's lead (404) and cannot see financials | ✅ |
| 8 | Overdue tasks counted | ✅ |
| 9 | CRM overview aggregation (pipeline vs won vs attributed orders) | ✅ |
| 10 | Subscription / module permission restrictions (member without `crm` → 403) | ✅ |
| 11 | Cross-company isolation | ✅ |
| 12 | Duplicate webhook/import replay (`source_ref`) is a no-op | ✅ |

## 7. Phases

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Customer 360°, contacts, leads, duplicate detection, merge, CSV import | ✅ |
| 2 | Configurable pipeline Kanban, quotations, Document Studio PDF, acceptance → order | ✅ |
| 3 | Activities timeline, tasks, overdue, payment-collection tasks | ✅ (no push notifications — gap) |
| 4 | Social CRM | 🟡 conversation → lead bridge only; Meta import of eligible inquiries, AI reply suggestions not built |
| 5 | After-sales service cases, returns/refunds through inventory & accounting services | ⏳ |
| 6 | BI Workspace CRM dashboards, configurable automation rules, segments & campaigns | ⏳ (Overview KPIs live in CRM page) |
