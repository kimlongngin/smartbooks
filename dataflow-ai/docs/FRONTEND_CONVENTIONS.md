# Frontend screen-conversion conventions (DataFlow AI)

You are converting an existing **Google Stitch** screen into a production React page that is wired to the
real backend. This is an implementation task, **not** a redesign.

## Sources (read before coding)
- `stitch_reference/dataflow_ai/DESIGN.md` — design system.
- `stitch_reference/<screen>/code.html` — **primary source**. Copy structure and Tailwind classes verbatim
  where practical. The Tailwind config in `apps/web/tailwind.config.ts` is identical to the Stitch config, so
  classes like `bg-surface-container-low`, `font-headline-sm text-headline-sm`, `px-space-xl`, `rounded-xl`
  work unchanged.
- `stitch_reference/<screen>/screen.png` — visual reference.
- Backend routes (source of truth for response shapes): `apps/api/src/routes/**/*.ts`, `apps/api/src/lib/dashboards.ts`,
  engines in `packages/dashboard-engine/src/*.ts`, `packages/etl-engine/src/*.ts`. Prisma models: `packages/database/prisma/schema.prisma`.

## What is already provided (DO NOT EDIT these shared files)
- `src/App.tsx` (routes), `src/main.tsx`, `src/index.css`, `tailwind.config.ts`
- `src/components/shells.tsx`: `<UserShell breadcrumb="…">` and `<AdminShell section="…">` — the sidebar/header
  from the Stitch screens. Render ONLY the `<main>` content of the Stitch screen inside the shell. Do not
  re-implement the sidebar or header.
- `src/components/ui.tsx`: `Icon`, `Button` (variants primary/secondary/destructive/ghost/teal, `icon`, `loading`),
  `UnavailableButton` (disabled + reason tooltip), `StatusPill` (job/dataset/etc. statuses), `Card`, `Spinner`,
  `PageLoader`, `Skeleton`, `ErrorState`, `EmptyState`, `Pagination`, `Modal`, `NotAvailableNote`, `PageHeader`.
- `src/lib/api.ts`: `api<T>(path, { method, body, query })` (adds CSRF header, same-origin cookies, throws
  `ApiError`), `uploadFile`, `downloadUrl(path, query)` for authorized downloads, `errorMessage(e)`.
- `src/lib/format.ts`: `fmtInt, fmtNum, fmtCompact, fmtCurrency, fmtPercent, fmtDelta, fmtBytes, fmtDuration,
  durationBetween, fmtDateTime, fmtDate, relativeTime, fmtMonth, formatMetric, cx`.
- `src/stores/index.ts`: `useAuth()` (user, role), `toast.success/error/info`.
- Libraries installed: @tanstack/react-query, @tanstack/react-table, recharts, @xyflow/react (React Flow v12,
  import '@xyflow/react/dist/style.css'), @dnd-kit/core, @dnd-kit/sortable, react-grid-layout (import
  'react-grid-layout/css/styles.css' and 'react-resizable/css/styles.css'), react-hook-form, zod, zustand.

## Rules
1. **Fidelity**: keep the Stitch layout, section order, typography, colors, spacing, icons and component shapes.
2. **Real data only**: every number, list, chart and status must come from the API. Replace example values
   (e.g. "99.98% uptime", "1,428 users", "AI confidence 94%", fake names, fake file names) with real data. If the
   backend has no data source for a decorative metric, replace it with the closest real metric or remove it — never
   fabricate. Do not claim AI: no AI provider is configured. Profiling/classification/suggestions are deterministic
   rule-based; label them honestly (e.g. "Automated profiling", "Rule-based suggestion").
3. **Every visible control works** or is rendered with `UnavailableButton` / disabled state + a clear reason
   (e.g. cloud imports, hot-swap, migration execution, process termination). Dangerous operations stay disabled.
4. Loading, error (`ErrorState` with retry), and empty states for every query.
5. Accessibility: semantic `<table>`, `<button type="button">`, `aria-label` on icon-only buttons, labels for inputs,
   keyboard reachable controls, visible focus.
6. Responsive: desktop first for admin; use `grid-cols-1 md:grid-cols-2 xl:grid-cols-4` style breakpoints, wrap dense
   tables in `overflow-x-auto`, collapse side panels below `lg`.
7. Use TanStack Query (`useQuery`/`useMutation`, `queryClient.invalidateQueries`) for all server state. Poll with
   `refetchInterval` only where live progress matters.
8. Put page-specific subcomponents in the page file or in `src/pages/<area>/<PageName>/*.tsx`. Do **not** modify
   files owned by other pages, shared files above, or anything under `apps/api` / `packages`. If you need a backend
   change, work around it client-side if possible and list the needed change in your final report.
9. TypeScript strict. Verify with `cd apps/web && npx tsc --noEmit -p .` (ignore errors in files you do not own)
   and `npx vite build` before finishing.

## Running services (already started)
- API: http://localhost:4000 (OpenAPI at /api/v1/docs). Web dev server: http://127.0.0.1:5173 (proxies /api).
- Seed accounts: admin `admin@dataflow.local` / `Admin#12345`; user `user@dataflow.local` / `User#12345`.
- Sample files: `tests/fixtures/beverage_sales_sample.xlsx` (recognized sales domain), `tests/fixtures/beverage_sales_sample.csv`,
  `tests/fixtures/generic_inventory_sample.xlsx` (generic path).
- To inspect real API responses with curl (network commands require running outside the sandbox):
  ```sh
  J=/tmp/df_cookies_$RANDOM
  curl -s -c $J -H 'Origin: http://localhost:5173' -H 'Content-Type: application/json' \
       -d '{"email":"admin@dataflow.local","password":"Admin#12345"}' http://localhost:4000/api/v1/auth/login
  curl -s -b $J http://localhost:4000/api/v1/admin/overview | head -c 2000
  # mutations also need: -H "X-CSRF-Token: $(grep df_csrf $J | awk '{print $7}')" -H 'Origin: http://localhost:5173'
  ```

## Final report
Return: files created, which Stitch controls are fully wired, which are intentionally disabled (and why), any
backend gaps, and the tsc/vite result.
