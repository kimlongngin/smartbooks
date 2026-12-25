import { Router } from 'express';
import { z } from 'zod';
import { ah, parse } from '../lib/core';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import {
  applyMonthEndFix,
  dismissMonthEndItem,
  evaluateMonthEnd,
  recordTaxPayment,
  runMonthEndAutopilot,
} from '../lib/monthEndClose';

/** Month-End Autopilot: /accounting/close/:periodKey … (mounted under /accounting). */
export const monthEndRouter = Router();

const periodParam = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');

monthEndRouter.get(
  '/close/:periodKey',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const periodKey = parse(periodParam, req.params.periodKey);
    res.json(await evaluateMonthEnd(company!.id, periodKey));
  }),
);

monthEndRouter.post(
  '/close/:periodKey/run',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const periodKey = parse(periodParam, req.params.periodKey);
    const body = parse(z.object({ lock: z.boolean().optional() }), req.body ?? {});
    res.json(await runMonthEndAutopilot(company!.id, periodKey, { id: req.user!.id, name: req.user!.name }, body));
  }),
);

monthEndRouter.post(
  '/close/:periodKey/fix',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const periodKey = parse(periodParam, req.params.periodKey);
    const body = parse(z.object({ code: z.string().min(2).max(60), itemId: z.string().max(120).optional() }), req.body);
    res.json(await applyMonthEndFix(company!.id, periodKey, body.code, body.itemId, { id: req.user!.id, name: req.user!.name }));
  }),
);

monthEndRouter.post(
  '/close/:periodKey/dismiss',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const periodKey = parse(periodParam, req.params.periodKey);
    const body = parse(
      z.object({ code: z.string().min(2).max(60), itemId: z.string().min(1).max(120), reason: z.string().trim().min(3, 'Give a short reason').max(300) }),
      req.body,
    );
    res.json(await dismissMonthEndItem(company!.id, periodKey, body.code, body.itemId, body.reason, { id: req.user!.id, name: req.user!.name }));
  }),
);

monthEndRouter.post(
  '/close/:periodKey/pay-tax',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const periodKey = parse(periodParam, req.params.periodKey);
    const body = parse(
      z.object({
        paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
        method: z.enum(['BANK', 'CASH']).default('BANK'),
        paymentRef: z.string().trim().min(3, 'Payment reference is required').max(120),
        officialFilingRef: z.string().trim().max(120).optional().nullable(),
        amountKhr: z.number().int().min(0).optional().nullable(),
      }),
      req.body,
    );
    const result = await recordTaxPayment(company!.id, periodKey, { id: req.user!.id, name: req.user!.name }, { ...body, paidAt: new Date(`${body.paidAt}T12:00:00Z`) });
    res.json({ ...result, state: await evaluateMonthEnd(company!.id, periodKey) });
  }),
);
