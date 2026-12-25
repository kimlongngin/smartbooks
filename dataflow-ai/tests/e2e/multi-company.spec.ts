import { test, expect } from '@playwright/test';
import { join } from 'node:path';

const fixtures = join(__dirname, '..', 'fixtures');

test.describe('Multi-company workspace creation, ETL & company switching', () => {
  test('one user creates two companies, runs ETL in both, and switches workspaces with full isolation', async ({ page }) => {
    const stamp = Date.now();
    const email = `e2e-mc-${stamp}@test.local`;
    const companyA = `ABC Trading ${stamp}`;
    const companyB = `XYZ Retail ${stamp}`;

    // 1. Register a fresh user
    await page.goto('/register');
    await page.getByLabel('Full name').fill('Multi Tenant Analyst');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill('Password1234');
    await page.getByLabel('Confirm password').fill('Password1234');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/app\/overview/, { timeout: 15000 });

    // 2. Create Company A via the 4-step wizard
    await page.goto('/app/companies/new');
    await page.getByLabel(/company name/i).fill(companyA);
    await page.getByTestId('wizard-next-btn').click();
    await page.getByLabel(/city/i).fill('Phnom Penh');
    await page.getByTestId('wizard-next-btn').click();
    await page.getByTestId('wizard-next-btn').click();
    await page.getByTestId('wizard-submit-btn').click();
    await expect(page).toHaveURL(/\/app\/companies\/[^/]+\/overview/, { timeout: 15000 });
    await expect(page.getByTestId('active-company-name')).toContainText(companyA);

    // 3. Upload beverage sales workbook in Company A & run ETL
    await page.goto('/app/upload');
    await page.getByLabel('Choose spreadsheet file').setInputFiles(join(fixtures, 'beverage_sales_sample.xlsx'));
    await expect(page.getByRole('button', { name: /Analyze & Process Data/ })).toBeEnabled({ timeout: 20000 });
    await page.getByRole('button', { name: /Analyze & Process Data/ }).click();
    await expect(page).toHaveURL(/\/app\/analysis\//, { timeout: 20000 });
    await page.getByRole('button', { name: /^Accept recommendations/ }).click();
    const sensitive = page.getByRole('button', { name: /Include sensitive/ });
    if (await sensitive.isVisible()) {
      await sensitive.click();
      await page.getByRole('button', { name: 'Accept all, including sensitive' }).click();
    }
    await page.getByRole('button', { name: /Start Automatic ETL/ }).click();
    await expect(page).toHaveURL(/\/app\/etl\//, { timeout: 15000 });
    const openDashA = page.getByRole('link', { name: /Open Generated Dashboard/ }).or(page.getByRole('button', { name: /Open Generated Dashboard/ }));
    await expect(openDashA.first()).toBeEnabled({ timeout: 90000 });

    // 4. Create Company B via the 4-step wizard
    await page.goto('/app/companies/new');
    await page.getByLabel(/company name/i).fill(companyB);
    await page.getByTestId('wizard-next-btn').click();
    await page.getByTestId('wizard-next-btn').click();
    await page.getByTestId('wizard-next-btn').click();
    await page.getByTestId('wizard-submit-btn').click();
    await expect(page).toHaveURL(/\/app\/companies\/[^/]+\/overview/, { timeout: 15000 });
    await expect(page.getByTestId('active-company-name')).toContainText(companyB);

    // Verify Company B has 0 datasets (does NOT show Company A's beverage_sales_sample)
    await page.goto('/app/datasets');
    await expect(page.getByText(/beverage_sales_sample/i)).toHaveCount(0);

    // 5. Upload generic inventory workbook in Company B & run ETL
    await page.goto('/app/upload');
    await page.getByLabel('Choose spreadsheet file').setInputFiles(join(fixtures, 'generic_inventory_sample.xlsx'));
    await expect(page.getByRole('button', { name: /Analyze & Process Data/ })).toBeEnabled({ timeout: 20000 });
    await page.getByRole('button', { name: /Analyze & Process Data/ }).click();
    await expect(page).toHaveURL(/\/app\/analysis\//, { timeout: 20000 });
    await page.getByRole('button', { name: /Start Automatic ETL/ }).click();
    await expect(page).toHaveURL(/\/app\/etl\//, { timeout: 15000 });
    const openDashB = page.getByRole('link', { name: /Open Generated Dashboard/ }).or(page.getByRole('button', { name: /Open Generated Dashboard/ }));
    await expect(openDashB.first()).toBeEnabled({ timeout: 90000 });

    // 6. On /app/datasets in Company B: sees generic_inventory_sample, NOT beverage_sales_sample
    await page.goto('/app/datasets');
    await expect(page.getByText(/generic_inventory_sample/i).first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/beverage_sales_sample/i)).toHaveCount(0);

    // 7. Switch back to Company A via the Company Selector dropdown
    await page.getByTestId('company-selector-trigger').click();
    await page.getByTestId('company-selector-menu').getByText(companyA).click();
    await expect(page.getByTestId('active-company-name')).toContainText(companyA, { timeout: 10000 });

    // On /app/datasets in Company A: sees beverage_sales_sample, NOT generic_inventory_sample
    await expect(page.getByText(/beverage_sales_sample/i).first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/generic_inventory_sample/i)).toHaveCount(0);
  });
});
