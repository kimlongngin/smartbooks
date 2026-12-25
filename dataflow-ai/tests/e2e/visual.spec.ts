/**
 * Visual fidelity capture: screenshots every implemented route at desktop width into
 * tests/e2e/.artifacts/screens/<stitch_folder>.png so they can be compared side by side with
 * stitch_reference/<stitch_folder>/screen.png. (Pixel diffs are not meaningful because the React
 * screens show real data instead of Stitch placeholder values; the check is structural/visual review.)
 * Also asserts every screen renders without an error boundary / uncaught page error.
 */
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const out = join(__dirname, '.artifacts', 'screens');
mkdirSync(out, { recursive: true });

async function login(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/(app|admin)\//);
}

async function capture(page: Page, path: string, name: string) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
  expect(errors, `${name}: ${errors.join('; ')}`).toEqual([]);
  await expect(page.getByText(/is being implemented/)).toHaveCount(0);
}

test('capture all 17 Stitch screens (admin session)', async ({ page }) => {
  test.setTimeout(240_000);
  await login(page, 'admin@dataflow.local', 'Admin#12345');
  const get = async (p: string) => (await page.request.get(`/api/v1${p}`)).json();
  const dashboards = await get('/dashboards?scope=all&pageSize=50');
  const sales = dashboards.items.find((d: { dataset?: { classification?: string } }) => d.dataset?.classification === 'beverage_sales') ?? dashboards.items[0];
  const jobs = await get('/etl/jobs?scope=all&status=SUCCEEDED&pageSize=1');
  const job = jobs.items[0];
  const widgets = await get('/admin/widget-patches');
  const migrations = await get('/admin/migrations?type=MIGRATION_SQL');

  const screens: [string, string][] = [
    ['/app/overview', 'user_dashboard_home'],
    ['/app/upload', 'upload_excel_file'],
    [`/app/analysis/${job.dataset.id}`, 'ai_data_analysis_and_validation'],
    [`/app/etl/${job.id}`, 'automatic_etl_processing'],
    [`/app/dashboards/${sales.id}`, 'executive_sales_profit_analytics_dashboard'],
    ['/admin/overview', 'admin_overview'],
    [`/admin/pipelines/${job.id}`, 'etl_pipeline_monitor'],
    ['/admin/schema', 'database_schema_management'],
    [`/admin/dashboard-builder/${sales.id}`, 'dashboard_management_admin_dashboard_builder'],
    ['/admin/users', 'user_management'],
    ['/admin/settings', 'system_settings_logs'],
    ['/admin/upload-staging', 'upload_history_file_staging'],
    ['/admin/templates', 'dashboard_templates_blueprint_gallery'],
    [`/admin/catalog?datasetId=${job.dataset.id}`, 'ai_data_catalog_lineage_explorer'],
    [migrations.items[0] ? `/admin/schema-migrations/${migrations.items[0].id}` : '/admin/schema-migrations', 'schema_migration_impact_simulation'],
    [widgets.items[0] ? `/admin/widget-patches/${widgets.items[0].id}` : '/admin/widget-patches', 'broken_widget_mapping_ast_patch_inspector'],
    ['/admin/materialized-views/sales.mv_monthly_sales', 'materialized_view_ddl_diff_agg_retailer_margins_q3'],
  ];
  for (const [path, name] of screens) await capture(page, path, name);
});

test('responsive: user overview and dashboard at tablet and mobile widths', async ({ page }) => {
  await login(page, 'admin@dataflow.local', 'Admin#12345');
  for (const [w, h, tag] of [
    [820, 1180, 'tablet'],
    [390, 844, 'mobile'],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await capture(page, '/app/overview', `responsive_overview_${tag}`);
    await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible();
  }
});
