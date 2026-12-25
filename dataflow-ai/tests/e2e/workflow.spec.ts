/**
 * Browser E2E: the full user workflow on the real stack, then admin inspection.
 * Requires API (4000), worker and web (WEB_URL, default http://127.0.0.1:5173) running.
 */
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

const fx = (f: string) => join(__dirname, '..', 'fixtures', f);
const expected = JSON.parse(readFileSync(fx('beverage_sales_expected.json'), 'utf8'));
const DB = process.env.BUSINESS_DATABASE_URL ?? 'postgresql://root:root@localhost:5440/sale_etl_db';
const stamp = Date.now();
const email = `e2e${stamp}@test.local`;
const money = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

async function apiAs(page: Page, method: string, path: string, data?: unknown) {
  const csrf = (await page.context().cookies()).find((c) => c.name === 'df_csrf')?.value ?? '';
  const res = await page.request.fetch(`/api/v1${path}`, { method, data, headers: { 'X-CSRF-Token': csrf, Origin: new URL(page.url()).origin } });
  return { status: res.status(), body: await res.json().catch(() => null) };
}

test.describe.serial('DataFlow AI user → admin workflow', () => {
  let datasetId = '';
  let jobId = '';
  let dashboardId = '';

  test('register, upload, analyze, transform, run ETL and open the generated dashboard', async ({ page }) => {
    // 1. Register & log in
    await page.goto('/register');
    await page.getByLabel('Full name').fill('E2E Analyst');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill('Password123');
    await page.getByLabel('Confirm password').fill('Password123');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/app\/overview/);
    await expect(page.getByRole('heading', { name: /Welcome(?: back)?, E2E/ })).toBeVisible();

    // 2–4. Upload a real workbook, select worksheet, preview
    await page.goto('/app/upload');
    await page.getByLabel('Choose spreadsheet file').setInputFiles(fx('beverage_sales_sample.xlsx'));
    await expect(page.getByRole('tab', { name: /Sheet 1: Data/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText(`Ready for analysis. ${expected.sourceRows.toLocaleString('en-US')} rows parsed.`)).toBeVisible();
    await expect(page.getByText(/Recognized: Beverage Sales/)).toBeVisible();
    await page.getByRole('button', { name: /Analyze & Process Data/ }).click();

    // 5–6. Profile, validate and approve transformation rules
    await expect(page).toHaveURL(/\/app\/analysis\/[0-9a-f-]{36}/);
    datasetId = page.url().split('/').pop()!;
    await expect(page.getByText('Rule-based Recommendations')).toBeVisible();
    await page.getByRole('button', { name: /^Accept recommendations/ }).click();
    const sensitive = page.getByRole('button', { name: /Include sensitive/ });
    if (await sensitive.isVisible()) {
      await sensitive.click();
      await page.getByRole('button', { name: 'Accept all, including sensitive' }).click();
    }

    // 7–8. Start ETL and monitor real background progress
    await page.getByRole('button', { name: /Start Automatic ETL/ }).click();
    await expect(page).toHaveURL(/\/app\/etl\/[0-9a-f-]{36}/);
    jobId = page.url().split('/').pop()!;
    const openDash = page.getByRole('link', { name: /Open Generated Dashboard/ }).or(page.getByRole('button', { name: /Open Generated Dashboard/ }));
    await expect(openDash.first()).toBeEnabled({ timeout: 90_000 });
    await expect(page.getByLabel('Overall ETL progress')).toBeVisible();

    // 9. PostgreSQL contains exactly the loadable records
    const pool = new pg.Pool({ connectionString: DB });
    const r = await pool.query('SELECT COUNT(*)::int n, SUM(total_sales)::float ts FROM sales.sale WHERE dataset_id = $1', [datasetId]);
    await pool.end();
    expect(r.rows[0].n).toBe(expected.loadableRows);
    expect(r.rows[0].ts).toBeCloseTo(expected.totalSales, 2);

    // 10–11. Open dashboard and check metric calculations
    await openDash.first().click();
    await expect(page).toHaveURL(/\/app\/dashboards\/[0-9a-f-]{36}/);
    dashboardId = page.url().split('/').pop()!.split('?')[0];
    await expect(page.getByText(money(expected.totalSales)).first()).toBeVisible();
    await expect(page.getByText(expected.unitsSold.toLocaleString('en-US')).first()).toBeVisible();

    // 12. Filter by date and region (URL-driven filters) and compare with PostgreSQL
    await page.goto(`/app/dashboards/${dashboardId}?from=2022-03-01&to=2022-08-31&f_region=West`);
    const pool2 = new pg.Pool({ connectionString: DB });
    const f = await pool2.query(
      `SELECT SUM(total_sales)::float ts FROM sales.v_sale_detail WHERE dataset_id=$1 AND region='West' AND invoice_date BETWEEN '2022-03-01' AND '2022-08-31'`,
      [datasetId],
    );
    await pool2.end();
    await expect(page.getByText(money(f.rows[0].ts)).first()).toBeVisible();
    await expect(page.getByLabel(/Remove filter/).first()).toBeVisible();

    // 13. Export a report
    await page.getByRole('button', { name: /^Export/ }).first().click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /Export CSV/ }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.csv$/);

    // Active company branding is visible in the workspace navigation
    await expect(page.getByTestId('active-company-name')).toContainText('E2E Analyst Workspace');

    // Export curated data from My Datasets
    await page.goto('/app/datasets');
    await page.getByRole('button', { name: /^Export(?: data)?:/ }).first().click();
    const [dsDownload] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /Excel workbook/ }).click()]);
    expect(dsDownload.suggestedFilename()).toMatch(/^E2E_Analyst_Workspace_.*\.xlsx$/);

    // Export a dashboard definition (the My Dashboards card menu no longer offers export; it lives on the dashboard page)
    await page.goto(`/app/dashboards/${dashboardId}`);
    await page.getByRole('button', { name: /^Export/ }).first().click();
    const [defDownload] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /dashboard definition/i }).click()]);
    expect(defDownload.suggestedFilename()).toMatch(/^E2E_Analyst_Workspace_.*\.dashboard\.json$/);
  });

  test('admin inspects the completed job and publishes a template version', async ({ page }) => {
    // 14. Sign in as administrator
    await page.goto('/login');
    await page.getByLabel('Email').fill('admin@dataflow.local');
    await page.getByLabel('Password').fill('Admin#12345');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/admin\/overview/);

    // 15. Inspect the completed ETL job
    await page.goto(`/admin/pipelines/${jobId}`);
    await expect(page.getByText(jobId.slice(0, 8)).first()).toBeVisible();
    await expect(page.getByText(/SUCCEEDED|Succeeded/).first()).toBeVisible();

    // 16. Edit and publish a dashboard template through the Templates screen
    await page.goto('/admin/templates');
    await expect(page.getByText('Executive Sales & Profit Analytics').first()).toBeVisible();
    const before = await apiAs(page, 'GET', '/admin/templates');
    const tplBefore = before.body.items.find((x: { key: string }) => x.key === 'executive_sales');
    const nextVersion = Math.max(...tplBefore.versions.map((v: { version: number }) => v.version)) + 1;
    await page.getByRole('button', { name: `Edit ${tplBefore.name}` }).click();
    const editor = page.getByRole('region', { name: 'Template editor' });
    await editor.getByLabel('Chart title').first().fill(`Revenue & Profit Trend (E2E ${stamp})`);
    await editor.getByLabel('Changelog').fill('E2E: renamed trend chart');
    await editor.getByRole('button', { name: 'Save as new version' }).click();
    await expect(page.getByText(`Draft version v${nextVersion} saved`)).toBeVisible();
    await editor.getByRole('button', { name: `Publish v${nextVersion}` }).click();
    await expect(page.getByText(/Version published/)).toBeVisible();
    const after = await apiAs(page, 'GET', '/admin/templates');
    const tplAfter = after.body.items.find((x: { key: string }) => x.key === 'executive_sales');
    const cur = tplAfter.versions.find((v: { id: string }) => v.id === tplAfter.currentVersionId);
    expect(cur.version).toBe(nextVersion);
    expect(cur.definition.charts[0].title).toContain(`E2E ${stamp}`);
    // restore the previous definition so the test leaves no visible changes behind
    const original = tplBefore.versions.find((v: { id: string }) => v.id === tplBefore.currentVersionId).definition;
    const restore = await apiAs(page, 'POST', `/admin/templates/${tplBefore.id}/versions`, { definition: original, changelog: 'E2E: restore previous definition' });
    expect((await apiAs(page, 'POST', `/admin/templates/${tplBefore.id}/versions/${restore.body.version.id}/publish`)).status).toBe(200);
  });

  test('RBAC: a business user cannot open the admin console or another user’s dashboard', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill('user@dataflow.local');
    await page.getByLabel('Password').fill('User#12345');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/app\/overview/);
    await page.goto('/admin/overview');
    await expect(page).toHaveURL(/\/unauthorized/);
    await page.goto(`/app/dashboards/${dashboardId}`);
    await expect(page.getByText(/Not found/).first()).toBeVisible();
  });
});
