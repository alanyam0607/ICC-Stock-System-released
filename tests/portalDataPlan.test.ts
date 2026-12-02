import test from 'node:test';
import assert from 'node:assert/strict';
import { BranchType, UserRole } from '../types';
import { getPortalDataPlan, getPortalBadgeDataPlan, PORTAL_DATA_TABLES } from '../lib/portalDataPlan';

const plan = (activeTab: string, role = UserRole.ADMIN) => getPortalDataPlan({ activeTab, role });
const sorted = (values: readonly string[]) => [...values].sort();

test('public, invite and login scopes do not load unrelated business tables', () => {
  assert.deepEqual(getPortalDataPlan({ role: null, activeTab: 'dashboard' }), ['branches', 'announcements']);
  assert.deepEqual(getPortalDataPlan({ role: UserRole.MASTER, activeTab: 'inventory', publicCourse: true }), []);
  assert.deepEqual(getPortalDataPlan({ role: null, activeTab: 'dashboard', tutorInvite: true }), ['branches']);
});

test('dashboard keeps analytics but only managers load the raw ledger; attendance keeps App-owned logs', () => {
  for (const role of [UserRole.TUTOR, UserRole.TERMINAL, UserRole.ADMIN, UserRole.MASTER]) {
    assert.deepEqual(plan('dashboard', role), ['branches', 'users', 'announcements', 'inventory_items', 'stocks', 'applications', 'distribution_records', ...([UserRole.MASTER, UserRole.ADMIN].includes(role) ? ['stock_movements'] : [])]);
    assert.deepEqual(plan('attendance', role), ['branches', 'users', 'attendance_logs']);
  }
});

test('all original stock and application routes retain secondary-action dependencies without badge-only reads', () => {
  const expected: Record<string, string[]> = {
    inventory: ['inventory_items', 'stocks', 'stock_movements'],
    transfer: ['inventory_items', 'stocks'], sales: ['inventory_items', 'stocks'],
    distribution: ['inventory_items', 'stocks', 'applications', 'distribution_records'],
    applications: ['inventory_items', 'stocks', 'applications'],
    accountApps: ['inventory_items', 'stocks', 'applications', 'distribution_records'],
    tqukApps: ['applications'], partsApp: ['inventory_items', 'applications'],
    competitions: ['competitions', 'competition_registrations'],
    demoAssets: ['inventory_items', 'stocks'],
    stocktake: ['inventory_items', 'stocks', 'stock_movements'],
    movements: ['inventory_items', 'stocks', 'stock_movements'],
    itemManagement: ['inventory_items'], userManagement: ['inventory_items'],
  };
  for (const [page, tables] of Object.entries(expected)) assert.deepEqual(sorted(plan(page)), sorted(['branches', 'users', ...tables]), page);
});

test('page-owned course/payroll reads do not trigger the eleven-table App load', () => {
  for (const page of ['resourceLibrary', 'tutorTraining', 'tutorShifts', 'schoolCourses', 'payrollAudit', 'expenseClaims', 'certSplitter']) {
    assert.deepEqual(plan(page), ['branches', 'users'], page);
  }
});

test('badges are an explicit plan respecting original visible roles and warehouse exclusions', () => {
  assert.deepEqual(getPortalBadgeDataPlan({ role: UserRole.ADMIN, activeTab: 'attendance' }), ['applications', 'distribution_records', 'competition_registrations']);
  assert.deepEqual(getPortalBadgeDataPlan({ role: UserRole.TUTOR, activeTab: 'attendance' }), ['distribution_records']);
  assert.deepEqual(getPortalBadgeDataPlan({ role: UserRole.TRAINEE, activeTab: 'attendance' }), []);
  assert.deepEqual(getPortalBadgeDataPlan({ role: UserRole.MASTER, activeTab: 'attendance', branchType: BranchType.WAREHOUSE }), []);
  const combined = getPortalDataPlan({ role: UserRole.ADMIN, activeTab: 'attendance', includeBadges: true });
  assert.deepEqual(combined, ['branches', 'users', 'applications', 'distribution_records', 'competition_registrations', 'attendance_logs']);
});

test('plans are deterministic complete-table sets and cannot be mutated by a previous caller', () => {
  const first = plan('inventory'); first.length = 0;
  const next = plan('inventory'); assert.equal(next.length, 5); assert.ok(!next.includes('applications')); assert.equal(new Set(next).size, next.length);
  assert.ok(next.every(table => PORTAL_DATA_TABLES.includes(table)));
  assert.deepEqual(plan('unknown-route'), plan('dashboard'));
});
