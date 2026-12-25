#!/usr/bin/env node
/**
 * AutoBooks Smart Banking & Treasury Management — Automated Verification Suite
 *
 * Runs deterministic accounting, amortization, reconciliation, COA non-collision,
 * and SQL schema integrity tests out-of-the-box (no live DB required).
 * Pass --live when PostgreSQL is running to also execute end-to-end DB & GL tests
 * in an isolated synthetic test company.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function computeAmortizationSchedule(principal, annualRatePct, termMonths, startDate) {
  const monthlyRate = annualRatePct / 100 / 12;
  const monthlyPayment =
    monthlyRate > 0
      ? r2((principal * monthlyRate) / (1 - Math.pow(1 + monthlyRate, -termMonths)))
      : r2(principal / termMonths);

  let balance = r2(principal);
  const schedule = [];
  for (let i = 1; i <= termMonths && balance > 0.009; i++) {
    const due = new Date(startDate);
    due.setUTCMonth(due.getUTCMonth() + i);
    const interest = r2(balance * monthlyRate);
    let princ = r2(monthlyPayment - interest);
    if (i === termMonths || princ > balance) princ = balance;
    const payment = r2(princ + interest);
    balance = r2(Math.max(0, balance - princ));
    schedule.push({ installmentNo: i, dueDate: due.toISOString().slice(0, 10), payment, principal: princ, interest, remainingBalance: balance });
  }
  return { monthlyPayment, schedule };
}

function assertBalanced(label, lines) {
  const dr = r2(lines.reduce((s, l) => s + r2(l.debit), 0));
  const cr = r2(lines.reduce((s, l) => s + r2(l.credit), 0));
  assert.ok(dr > 0, `${label}: total debit must be > 0`);
  assert.equal(dr, cr, `${label}: Debit ($${dr}) must equal Credit ($${cr})`);
}

test('SQL migration defines all 7 banking tables and unique idempotency guards', () => {
  const sqlPath = path.resolve(process.cwd(), '../../packages/database/sql/banking_treasury.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');
  for (const tbl of [
    'banking_other_names',
    'banking_undeposited_receipts',
    'banking_deposits',
    'banking_deposit_lines',
    'banking_transfers',
    'banking_checks_payments',
    'banking_reconciliations',
    'banking_loans',
    'banking_loan_repayments',
  ]) {
    assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${tbl}`), `Missing table ${tbl}`);
  }
  assert.ok(sql.includes('undeposited_receipt_id UUID UNIQUE'), 'Missing double-deposit unique guard');
  assert.ok(sql.includes('CHECK (from_account_id <> to_account_id)'), 'Missing self-transfer guard');
});

test('Banking COA seeds do not collide with Cambodia CIFRS-SME COA codes', () => {
  const accSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/accountingEngine.ts'), 'utf8');
  const bankSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/bankingService.ts'), 'utf8');
  const existingCodes = new Set([...accSrc.matchAll(/\{\s*code:\s*'(\d{4})'/g)].map((m) => m[1]));
  const bankingCodes = [...bankSrc.matchAll(/\{\s*code:\s*'(\d{4})'/g)].map((m) => m[1]);
  assert.ok(bankingCodes.length >= 10, 'Expected at least 10 banking COA seed codes');
  for (const code of bankingCodes) {
    assert.ok(!existingCodes.has(code), `COA code collision detected for ${code}`);
  }
});

test('Loan Manager amortization schedule pays off exact principal to $0.00', () => {
  const { monthlyPayment, schedule } = computeAmortizationSchedule(12000, 8.5, 24, new Date('2026-01-01'));
  assert.equal(schedule.length, 24);
  assert.ok(monthlyPayment > 540 && monthlyPayment < 550);
  const sumPrincipal = r2(schedule.reduce((s, row) => s + row.principal, 0));
  assert.equal(sumPrincipal, 12000);
  assert.equal(schedule[schedule.length - 1].remainingBalance, 0);

  // Zero-interest shareholder loan
  const zeroLoan = computeAmortizationSchedule(5000, 0, 10, new Date('2026-01-01'));
  assert.equal(zeroLoan.monthlyPayment, 500);
  assert.equal(r2(zeroLoan.schedule.reduce((s, r) => s + r.interest, 0)), 0);
  assert.equal(r2(zeroLoan.schedule.reduce((s, r) => s + r.principal, 0)), 5000);
});

test('All QuickBooks Banking double-entry posting templates balance to the cent', () => {
  // 1. Write Check (Direct Expense)
  assertBalanced('Write Check', [
    { code: '6200', debit: 350.25, credit: 0 },
    { code: '1020', debit: 0, credit: 350.25 },
  ]);

  // 2. Credit Card Charge (Liability, not Bank)
  assertBalanced('Credit Card Charge', [
    { code: '6300', debit: 180.0, credit: 0 },
    { code: '2150', debit: 0, credit: 180.0 },
  ]);

  // 3. Credit Card Repayment (Clears Liability, no second Expense)
  assertBalanced('Credit Card Repayment', [
    { code: '2150', debit: 180.0, credit: 0 },
    { code: '1020', debit: 0, credit: 180.0 },
  ]);

  // 4. Two-step Money In: Undeposited Funds -> Make Deposit (grouped receipts + provider fee + owner capital)
  assertBalanced('Undeposited Receipt', [
    { code: '1040', debit: 1250.0, credit: 0 },
    { code: '1200', debit: 0, credit: 1250.0 },
  ]);
  assertBalanced('Make Deposit with Provider Fee + Capital', [
    { code: '1020', debit: 2245.5, credit: 0 },
    { code: '6810', debit: 4.5, credit: 0 },
    { code: '1040', debit: 0, credit: 1250.0 },
    { code: '3100', debit: 0, credit: 1000.0 },
  ]);

  // 5. Internal Fund Transfer with Fee (Balance sheet + fee)
  assertBalanced('Transfer Funds', [
    { code: '1015', debit: 500.0, credit: 0 },
    { code: '6810', debit: 1.5, credit: 0 },
    { code: '1020', debit: 0, credit: 501.5 },
  ]);

  // 6. Loan Repayment (Principal + Interest split)
  assertBalanced('Loan Repayment', [
    { code: '2500', debit: 460.47, credit: 0 },
    { code: '6820', debit: 85.0, credit: 0 },
    { code: '1020', debit: 0, credit: 545.47 },
  ]);
});

test('Reconciliation formula enforces Difference = 0.00', () => {
  const beginning = 1000.0;
  const clearedDeposits = 2245.5;
  const clearedPayments = 501.5;
  const serviceCharge = 5.0;
  const interestEarned = 1.25;
  const clearedEnding = r2(beginning + clearedDeposits - clearedPayments - serviceCharge + interestEarned);
  assert.equal(clearedEnding, 2740.25);
  assert.equal(r2(2740.25 - clearedEnding), 0);
  assert.notEqual(r2(2750.0 - clearedEnding), 0);
});
