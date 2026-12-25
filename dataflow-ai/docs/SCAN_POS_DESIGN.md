# Nexora Scan-First Sales & Inventory — Design

Status: 2026-11-30. Builds on the scan foundation already in the codebase (`scanPosService.ts`, `barcodeLabelPdf.ts`,
`ProductScanner.tsx`, `ScanInventoryWorkbench.tsx`, migration `20261130020000_scan_pos_inventory`) and hardens it.
Nothing here replaces the existing Sales, Inventory, Accounting or Document Studio flows; every stock change still goes
through `applyInventoryMovement` (row lock + idempotency key + ledger posting) and every sale through `createSalesOrder`.

## 1. Data-entry gap analysis

| Area | What existed | Gap found in audit | Fix |
|---|---|---|---|
| Product identifiers | `products.sku` unique per company; `barcode` + partial unique index (active, case-insensitive) | `POST /products` did not check the barcode → duplicate hit the index and returned **500**; `PATCH /products/:id` could not set a barcode at all; a barcode could equal another product's SKU or a variant code, so one scan matched two products | `assertIdentifiersAvailable()` checks barcode, SKU and variant codes across all active products on create, update, quick-add and import → 409 with the clashing product |
| Variants | Product form stores `[{label, priceDelta}]`; scan lookup expected `[{sku, barcode, name, price, stockQty}]` | Two incompatible shapes; lookup only scanned the newest **500** products for variant codes; variant `stockQty` in JSON is never moved by stock movements (fictional stock) | One normalised shape `{label, sku?, barcode?, priceDelta?, price?}` (old keys still read). Variant price = `price` ?? `sellingPrice + priceDelta`. Variants share the parent's stock (that is what movements maintain). Lookup searches every product's variants in SQL |
| Lookup | `POST /commerce/scan/lookup`, company-isolated, KHQR detection, UPC-A↔EAN-13 | Is a POST → module guard required **WRITE**, so READ-only stock checkers could not scan | Registered as a read-only POST for the module guard |
| POS sale | `SalesInvoicesPage` cart → `POST /commerce/orders` (+ `/payments`) | **Price came from the browser**: a lowered `unitPrice` bypassed the discount-limit check. **No idempotency**: a retried "Complete sale" created a second order and deducted stock twice. Variant lines merged into the parent line. Stock failure after order creation left a confirmed order with partial deduction | New `POST /commerce/pos/checkout`: server prices every catalog line, aggregates quantity per product for the stock check, requires an idempotency key (unique per company on `sales_orders`), records payment once, cancels (never deletes) the order if stock deduction fails, returns invoice/receipt document ids |
| Receiving | `POST /inventory/goods-receipts` | Receipt saved as CONFIRMED **before** stock posted, so a mid-way failure left a "confirmed" receipt with partial stock; concurrent replays raised a unique-index 500; random receipt numbers could collide; archived products accepted; UI generated a new idempotency key on every click | Receipt claimed as `POSTING` (unique idempotency key), lines posted with per-line idempotent movements, then `CONFIRMED`; a replay resumes an unfinished receipt. Numbers from `nextDocumentNumber('GOODS_RECEIPT','GR')`. UI keeps one key per draft |
| Counting | Session → lines → submit → approve | Approval recomputed `counted − current stock`, so **sales made between counting and approval were silently reversed**; approval allowed straight from IN_PROGRESS (no review); two devices scanning the same item lost increments; concurrent approvals not claimed | Approval posts the recorded variance (`counted − expected at count time`), requires `SUBMITTED`, claims the session atomically (`APPROVING`), needs module **APPROVE**; increments are atomic SQL updates |
| Quick add | `POST /products/quick-register` | Any MEMBER could post opening stock (a ledger-valued movement); random SKU collisions returned 409 to the user | Opening stock needs module **APPROVE**; internal SKU allocation retries until free |
| Import | Parse → preview → commit | Rows without SKU or barcode got a **random** SKU, so a retry created duplicates; preview listed only 200 rows and no downloadable error report | Rows without codes match an existing product by exact name, else get a deterministic `IMP-<hash>` SKU (retry-safe); full error list returned; stock never touched (unchanged) |
| Labels | pdfkit A4 / 50×30 mm thermal; EAN-13 when check digit valid else Code 128B; QR | Code 128B **silently truncated** to 32 chars and dropped non-ASCII, printing a label that scans as a different code; prints not audited | Labels whose code can't be encoded exactly are rejected (422, listed); every print is audited. EAN/UPC are only printed when the product already carries a valid one — no GTINs are generated |
| Dashboards | Unified Financial BI has inventory valuation & COGS | No receiving, adjustment, low-stock, stock-accuracy or sales-by-product figures | `inventoryOperations` block from persisted movements, orders and approved counts (never from scan logs), shown in Automation & BI Reports and in the Scan workbench |
| Permissions | `requireModuleGuard('sales_commerce')` + company role checks | No distinction between counting and approving adjustments | Mapping in §5 |

## 2. Scanner technology recommendation

**`html5-qrcode` 2.3.8** (already a dependency). It wraps ZXing-js, so decoding works on iOS Safari, Android Chrome
and desktop webcams without the native `BarcodeDetector` API: where the browser has BarcodeDetector (Chrome on
Android/desktop) it is used as the fast primary decoder with ZXing as the fallback; elsewhere (iOS Safari, Firefox)
ZXing alone decodes. It handles camera enumeration, `facingMode`, torch constraints and the preview element. `@zxing/browser`
would mean writing that camera plumbing ourselves, with no gain in formats. Formats enabled: QR, EAN-13, EAN-8, UPC-A,
UPC-E, Code 128, Code 39, ITF. USB/Bluetooth scanners act as keyboards and are handled by the focused input
(keyboard-wedge), so they need no library.

## 3. React component design

- `ProductScanner` (reusable; used by POS, Receive, Count, Labels): input that auto-focuses for keyboard-wedge scanners
  + manual entry; camera opens only on a button press; front/rear selection; torch where supported; beep + coloured
  feedback strip; ambiguous-match picker; KHQR payment rejection; unknown-code → `onNotFound` (Quick Add).
  Camera scans use a 1.4 s same-code cooldown (the camera re-reads the same frame); keyboard scans are queued, never
  dropped, so a cashier can scan the same item twice in a row to make qty 2. Camera tracks are stopped on close/unmount.
- `QuickAddProductModal`: barcode pre-filled, SKU suggested, category, prices, unit, image URL, tax class, supplier;
  opening stock only shown to approvers.
- POS (`SalesInvoicesPage` → Quick Sale): scan → cart line keyed by product + variant; scan again = +1; qty controls
  limited by available stock; line/order discounts within the member's limit; payment; Document Studio invoice/receipt
  preview & print. One idempotency key per cart, renewed only after success.
- `ScanInventoryWorkbench` (Sales & Commerce → Scan & Labels): Receive, Count, Labels, Import, Insights.

## 4. API integration plan

| Endpoint | Purpose | Permission |
|---|---|---|
| `POST /commerce/scan/lookup` | decode → company product/variant, price, stock | sales_commerce READ |
| `POST /commerce/pos/checkout` | priced, stock-checked, idempotent sale + payment + documents | WRITE |
| `POST /commerce/products/quick-register` | Quick Add (opening stock needs APPROVE) | WRITE |
| `POST/PATCH /commerce/products` | now identifier-checked; PATCH can set barcode, unit, variants | WRITE |
| `GET/POST /commerce/inventory/goods-receipts` | list / confirm receipt (resumable, idempotent) | READ / WRITE |
| `…/inventory/count-sessions[/:id/lines\|submit\|approve]` | count, submit, approve | WRITE; approve = APPROVE |
| `POST /commerce/products/labels/pdf` | A4 / thermal labels | WRITE |
| `POST /commerce/products/import/{parse,commit}` | preview / commit | WRITE |
| `GET /commerce/inventory/insights` | operational KPIs | READ |

## 5. Permission mapping (existing RBAC, no new permission system)

| Requested permission | Nexora enforcement |
|---|---|
| `sales.scan` | `sales_commerce` ≥ READ (lookup is a read-only POST) |
| `sales.create` | `sales_commerce` ≥ WRITE + discount limit from `salesDiscountEngine` |
| `inventory.receive`, `inventory.count` | `sales_commerce` ≥ WRITE |
| `inventory.adjust` (approve count, opening stock) | `sales_commerce` = APPROVE (company OWNER/ADMIN have it by default) |
| `products.create`, `products.edit`, `labels.print` | `sales_commerce` ≥ WRITE |

Subscription: every route sits behind `requireModuleGuard('sales_commerce')`, so an unpurchased/expired module blocks
writes (reads stay available for history).

## 6. PostgreSQL migration plan

Already applied (`20261130020000_scan_pos_inventory`): `products.barcode_format/unit/supplier_name`, partial unique
barcode index, `stock_count_sessions/lines`, `goods_receipts/lines`, `scan_activity_logs`.

New, additive (`20261130030000_scan_pos_hardening`):
- `sales_orders.idempotency_key` + unique `(company_id, idempotency_key)` — POS replay protection.
- `commerce_payments.idempotency_key` + unique `(company_id, idempotency_key)` — payment recorded once per checkout.
- index on `inventory_movements (company_id, movement_type, created_at)` for the insights queries.
No existing rows are rewritten; inventory history is untouched.

## 7. Testing strategy

Automated (vitest + supertest against the dev database, throwaway companies): lookup found / variant / unknown /
KHQR / ambiguous / cross-company; duplicate identifiers on create, update, quick-add; READ-only member can scan but not
sell; module not entitled → write blocked; POS server pricing, idempotent replay, insufficient stock (no order left
behind), variant line; receipt replay and resume; count with an intervening sale; approval requires submit + APPROVE;
import retry without codes; label rejection of unencodable codes; insights reflect persisted transactions only.

Manual device matrix (cannot be automated here): Android Chrome rear camera, iPhone Safari (HTTPS required for camera),
desktop webcam, USB scanner as keyboard, permission denied, damaged barcode → manual entry. Use test products/
warehouses; never approve counts against production stock.

## 8. Implementation status (2026-11-30)

Done: all eight priorities — scanner, lookup, scan-to-cart POS, quick add, scan-to-receive, scan-to-count, labels,
insights (Scan & Labels → Inventory Insights, and Automation & BI Reports → Inventory & Procurement).
Tests: `tests/integration/scan-pos-http.test.ts` (12, HTTP level) + `scan-pos-inventory.test.ts` (6, service level).

Known limits — not built, decide before relying on them:
- **Warehouses are labels, not separate balances.** `products.stock_qty` is one balance per product; the warehouse is
  recorded on each movement. A count "in Warehouse A" compares against the product's total stock. Per-warehouse
  balances need a stock-by-location table first.
- **No purchase-order or supplier master.** PO reference and supplier are free text on the receipt. Supplier bills in
  Accounting are not linked to receipts.
- **Batch/lot and expiry** are recorded on receipt lines (and in the movement note) only — no lot-level stock, FEFO or
  expiry alerts.
- **Labels** are generated directly as PDF (A4 sheet, 50×30 mm thermal) and audited; they are not stored as Document
  Studio documents. Thermal printers print the PDF; no ZPL/ESC-POS driver. Invoices and receipts do use Document Studio.
- **Custom (non-catalog) POS lines** keep the cashier-entered price, as before.
- **Device testing** on real Android/iPhone/webcam/USB scanners has not been done here (headless browser, no camera);
  run the manual matrix in §7 before rollout. Camera access requires HTTPS outside localhost.
- **Scan activity logs** have no retention policy yet.
