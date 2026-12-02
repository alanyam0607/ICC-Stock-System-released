import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformSync } from 'esbuild';
import { createClient } from '@supabase/supabase-js';
import { UserRole } from '../types';
import { readCompleteTable } from '../lib/completeTableRead';
import { getPortalDataPlan } from '../lib/portalDataPlan';
import {
  canViewStockMovements, matchesStockMovementBranch, scopeStockMovementQuery,
  stockMovementBranch, stockMovementRealtimeFilter,
} from '../lib/stockMovementAccess';

const master = { role: UserRole.MASTER, branchId: 'main' };
const admin = { role: UserRole.ADMIN, branchId: 'main' };
const denied = [UserRole.TUTOR, UserRole.TRAINEE, UserRole.TERMINAL, UserRole.RESIGNED, 'unknown'];

test('only Master/Admin can request ledger snapshots, including forged page routes', () => {
  for (const role of denied) {
    const viewer = { role, branchId: 'main' };
    assert.equal(canViewStockMovements(viewer), false);
    assert.throws(() => stockMovementBranch(viewer));
    for (const activeTab of ['dashboard', 'inventory', 'stocktake', 'movements', 'unknown']) {
      assert.ok(!getPortalDataPlan({ role: role as UserRole, activeTab }).includes('stock_movements'), `${role}/${activeTab}`);
    }
  }
  assert.equal(canViewStockMovements(master), true);
  assert.equal(canViewStockMovements(admin), true);
  assert.equal(canViewStockMovements(null), false);
});

function mockDatabase() {
  const calls: URL[] = [];
  const rows = [
    { id: 'm-1', branch_id: 'main', item_id: 'item-1' },
    { id: 'm-2', branch_id: 'fortress-hill', item_id: 'item-1' },
    { id: 'm-3', branch_id: 'main', item_id: 'item-2' },
  ];
  const client = createClient('https://database.invalid', 'public-test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      calls.push(url);
      const filter = url.searchParams.get('branch_id');
      const matching = filter ? rows.filter(row => `eq.${row.branch_id}` === filter) : rows;
      // A low server cap must not truncate a complete, home-only history.
      const offset = Number(url.searchParams.get('offset') || 0);
      return new Response(JSON.stringify(matching.slice(offset, offset + 1)), {
        headers: { 'Content-Type': 'application/json' },
      });
    } },
  });
  return { client, calls };
}

test('actual SDK requests apply exact home branch on every complete-reader page', async () => {
  const { client, calls } = mockDatabase();
  const result = await readCompleteTable(client, 'stock_movements', query => scopeStockMovementQuery(query, admin));
  assert.equal(result.error, null);
  assert.deepEqual(result.data.map(row => row.id), ['m-1', 'm-3']);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(url => url.searchParams.get('branch_id') === 'eq.main'));
  assert.deepEqual(calls.map(url => url.searchParams.get('offset')), ['0', '1', '2']);
});

test('Master preserves complete all-branch history without an implicit home filter', async () => {
  const { client, calls } = mockDatabase();
  const result = await readCompleteTable(client, 'stock_movements', query => scopeStockMovementQuery(query, master));
  assert.equal(result.error, null);
  assert.equal(result.data.length, 3);
  assert.ok(calls.every(url => !url.searchParams.has('branch_id')));
});

test('missing home or denied role fails before any remote request', async () => {
  for (const viewer of [null, { role: UserRole.ADMIN }, { role: UserRole.ADMIN, branchId: ' ' }, { role: UserRole.TUTOR, branchId: 'main' }]) {
    const { client, calls } = mockDatabase();
    const result = await readCompleteTable(client, 'stock_movements', query => scopeStockMovementQuery(query, viewer));
    assert.ok(result.error);
    assert.deepEqual(result.data, []);
    assert.equal(calls.length, 0);
  }
});

test('Realtime uses exact home filter and skips restricted or unsupported scopes', () => {
  assert.equal(stockMovementRealtimeFilter(master), undefined);
  assert.equal(stockMovementRealtimeFilter(admin), 'branch_id=eq.main');
  assert.equal(stockMovementRealtimeFilter({ ...admin, branchId: 'fortress-hill' }), 'branch_id=eq.fortress-hill');
  for (const role of denied) assert.equal(stockMovementRealtimeFilter({ role, branchId: 'main' }), null);
  assert.equal(stockMovementRealtimeFilter({ role: UserRole.ADMIN }), null);
  assert.equal(stockMovementRealtimeFilter({ ...admin, branchId: 'main,other' }), null);
  assert.equal(matchesStockMovementBranch(admin, { branch_id: 'main' }), true);
  assert.equal(matchesStockMovementBranch(admin, { branch_id: 'fortress-hill' }), false);
  assert.equal(matchesStockMovementBranch(admin, { branch_id: 'MAIN' }), false);
  assert.equal(matchesStockMovementBranch(admin, {}), false);
  assert.equal(matchesStockMovementBranch(master, { branch_id: 'other' }), true);
});

test('actual Movements entry blocks rendering its workspace for every non-management role', () => {
  const source = readFileSync(new URL('../pages/Movements.tsx', import.meta.url), 'utf8');
  const fragment = source.slice(source.lastIndexOf('const Movements: React.FC<MovementsProps>'));
  assert.ok(fragment.startsWith('const Movements:'), 'use the actual page entry, not a copied implementation');
  const built = transformSync(fragment, { loader: 'tsx', format: 'cjs', jsx: 'transform' }).code;
  const module = { exports: {} as any };
  let mounted = 0;
  const Workspace = () => { mounted++; return React.createElement('p', null, 'confirmed workspace'); };
  new Function('module', 'exports', 'React', 'canViewStockMovements', 'MovementsWorkspace', built)(
    module, module.exports, React, canViewStockMovements, Workspace,
  );
  for (const role of denied) {
    const markup = renderToStaticMarkup(React.createElement(module.exports.default, { user: { role, branchId: 'main' } }));
    assert.match(markup, /role="alert"/);
    assert.doesNotMatch(markup, /confirmed workspace/);
  }
  assert.equal(mounted, 0);
  for (const user of [admin, master]) {
    assert.match(renderToStaticMarkup(React.createElement(module.exports.default, { user })), /confirmed workspace/);
  }
  assert.equal(mounted, 2);
});
