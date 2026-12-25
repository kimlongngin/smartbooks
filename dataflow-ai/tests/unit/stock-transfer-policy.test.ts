import { describe, it, expect } from 'vitest';
import {
  approvalDenialReason,
  findApplicableApprovalPolicy,
  type Actor,
  type PolicyRule,
} from '../../apps/api/src/lib/stockTransferService';

const rule = (over: Partial<PolicyRule>): PolicyRule => ({
  id: over.id ?? 'r',
  name: over.name ?? 'rule',
  isActive: true,
  priority: 100,
  ruleType: 'APPROVAL_THRESHOLD',
  fromWarehouseId: null,
  toWarehouseId: null,
  minTotalValue: null,
  minTotalQty: null,
  ...over,
});

const t = (totalValue: number, totalQty: number, fromWarehouseId = 'A', toWarehouseId = 'B') => ({ fromWarehouseId, toWarehouseId, totalValue, totalQty });

describe('findApplicableApprovalPolicy', () => {
  it('auto-approves when there are no rules or no threshold is reached', () => {
    expect(findApplicableApprovalPolicy([], t(1_000_000, 1_000_000))).toBeNull();
    expect(findApplicableApprovalPolicy([rule({ minTotalValue: 500 })], t(499.99, 10))).toBeNull();
  });

  it('requires approval at or above the value threshold, or the quantity threshold', () => {
    const r = rule({ minTotalValue: 500, minTotalQty: 100 });
    expect(findApplicableApprovalPolicy([r], t(500, 1))).toBe(r);
    expect(findApplicableApprovalPolicy([r], t(1, 100))).toBe(r);
    expect(findApplicableApprovalPolicy([r], t(499, 99))).toBeNull();
  });

  it('ignores inactive rules and other rule types', () => {
    expect(findApplicableApprovalPolicy([rule({ minTotalValue: 1, isActive: false })], t(10, 1))).toBeNull();
    expect(findApplicableApprovalPolicy([rule({ minTotalValue: 1, ruleType: 'ROUTE' })], t(10, 1))).toBeNull();
  });

  it('applies warehouse-scoped rules only to matching routes', () => {
    const fromA = rule({ id: 'fromA', fromWarehouseId: 'A', minTotalValue: 1 });
    const toC = rule({ id: 'toC', toWarehouseId: 'C', minTotalValue: 1 });
    expect(findApplicableApprovalPolicy([fromA, toC], t(10, 1, 'A', 'B'))?.id).toBe('fromA');
    expect(findApplicableApprovalPolicy([fromA, toC], t(10, 1, 'X', 'C'))?.id).toBe('toC');
    expect(findApplicableApprovalPolicy([fromA, toC], t(10, 1, 'X', 'B'))).toBeNull();
  });

  it('picks by priority, then the most specific scope', () => {
    const general = rule({ id: 'general', minTotalValue: 1, priority: 10 });
    const specific = rule({ id: 'specific', fromWarehouseId: 'A', toWarehouseId: 'B', minTotalValue: 1, priority: 10 });
    const urgent = rule({ id: 'urgent', minTotalValue: 1, priority: 1 });
    expect(findApplicableApprovalPolicy([general, specific], t(10, 1))?.id).toBe('specific');
    expect(findApplicableApprovalPolicy([general, specific, urgent], t(10, 1))?.id).toBe('urgent');
  });

  it('falls through to a lower-priority rule whose threshold is reached', () => {
    const strictFirst = rule({ id: 'big', minTotalValue: 10_000, priority: 1 });
    const qtyRule = rule({ id: 'qty', minTotalQty: 50, priority: 2 });
    expect(findApplicableApprovalPolicy([strictFirst, qtyRule], t(100, 60))?.id).toBe('qty');
  });
});

describe('approvalDenialReason', () => {
  const actor = (role: string | null, id = 'u1', isPlatformAdmin = false): Actor => ({ id, name: 'x', role, isPlatformAdmin });
  const policy = { approverRoles: ['OWNER', 'ADMIN'], allowSelfApproval: false };

  it('allows an approver role who did not request the transfer', () => {
    expect(approvalDenialReason(actor('ADMIN'), { requestedById: 'u2' }, policy)).toBeNull();
  });

  it('refuses roles outside the policy', () => {
    expect(approvalDenialReason(actor('MEMBER'), { requestedById: 'u2' }, policy)).toMatch(/OWNER \/ ADMIN/);
  });

  it('refuses self-approval unless the policy allows it', () => {
    expect(approvalDenialReason(actor('OWNER'), { requestedById: 'u1' }, policy)).toMatch(/you requested/);
    expect(approvalDenialReason(actor('OWNER'), { requestedById: 'u1' }, { ...policy, allowSelfApproval: true })).toBeNull();
  });

  it('falls back to Owner/Admin when the policy was deleted', () => {
    expect(approvalDenialReason(actor('ADMIN'), { requestedById: 'u2' }, null)).toBeNull();
    expect(approvalDenialReason(actor('MEMBER'), { requestedById: 'u2' }, null)).not.toBeNull();
  });

  it('lets a platform admin override decide (but still not their own request)', () => {
    expect(approvalDenialReason(actor(null, 'admin', true), { requestedById: 'u2' }, policy)).toBeNull();
    expect(approvalDenialReason(actor(null, 'admin', true), { requestedById: 'admin' }, policy)).not.toBeNull();
  });
});
