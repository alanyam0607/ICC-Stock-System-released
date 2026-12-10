import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AGENT_SCOPES, AgentApiError, type AgentDatabase, type AgentPrincipal, type AgentScope } from '../lib/agentTypes';
import { deriveAgentUserPolicy } from '../lib/agentUserAccess';
import { createAgentData } from '../lib/agentData';
import { createAgentSelfSchedule } from '../lib/agentSelfSchedule';
import { createAgentWrites } from '../lib/agentWrites';
import { readMasterStockLedger } from '../lib/agentStockLedger';
import { branchActions, branchPatch } from '../lib/agentBranchApproval';
import { createMasterReview } from '../lib/agentMasterReview';
import { createAgentStaffWorkflows } from '../lib/agentStaffWorkflows';
import { createAgentLogistics } from '../lib/agentLogistics';
import { createAgentCompetitions } from '../lib/agentCompetitions';
import { createAgentDemoAssets } from '../lib/agentDemoAssets';
import { agentDiscovery } from '../lib/agentOpenApi';

const KEY = 'test-idempotency-key-0001';
const HASH = 'b'.repeat(64);
const ASSET_UUID = '00000000-0000-4000-8000-000000000099';
const code = (expected: string) => (err: unknown) => err instanceof AgentApiError && err.code === expected;

function makePrincipal(
  role: 'master' | 'admin' | 'tutor' | 'trainee',
  branchId = 'main',
  branchType: 'main' | 'branch' | 'warehouse' = branchId === 'main' ? 'main' : branchId === 'kwai-chung-wh' ? 'warehouse' : 'branch',
  branchName = branchId,
): AgentPrincipal {
  const user = { id: `u-${role}-${branchId}`, username: `${role}@${branchId}`, fullName: `${role} User`, role, branchId };
  return {
    ...deriveAgentUserPolicy(user, { id: branchId, name: branchName, type: branchType }),
    id: `key-${role}-${branchId}`,
    ownerId: user.id,
    ownerRole: role,
  };
}

function mockQuery(rowsData: any[], recorder?: { filters: any[]; selected?: string }) {
  const state = { rows: [...rowsData] };
  const chain: any = {
    select(cols: string) {
      if (recorder) recorder.selected = cols;
      return chain;
    },
    eq(col: string, val: any) {
      recorder?.filters.push(['eq', col, val]);
      state.rows = state.rows.filter((r) => r[col] === val);
      return chain;
    },
    neq(col: string, val: any) {
      recorder?.filters.push(['neq', col, val]);
      state.rows = state.rows.filter((r) => r[col] !== val);
      return chain;
    },
    in(col: string, vals: any[]) {
      recorder?.filters.push(['in', col, vals]);
      state.rows = state.rows.filter((r) => vals.includes(r[col]));
      return chain;
    },
    not(col: string, op: string, val: any) {
      recorder?.filters.push(['not', col, op, val]);
      if (op === 'is' && val === null) state.rows = state.rows.filter((r) => r[col] !== null && r[col] !== undefined);
      return chain;
    },
    gte() {
      return chain;
    },
    lt() {
      return chain;
    },
    lte() {
      return chain;
    },
    or(expr: string) {
      recorder?.filters.push(['or', expr]);
      return chain;
    },
    order() {
      return chain;
    },
    limit(n: number) {
      state.rows = state.rows.slice(0, n);
      return chain;
    },
    range(from: number, to: number) {
      state.rows = state.rows.slice(from, to + 1);
      return chain;
    },
    insert(payload: any) {
      const inserted = Array.isArray(payload) ? payload : [payload];
      state.rows = inserted;
      return chain;
    },
    async abortSignal() {
      return { data: state.rows, error: null };
    },
  };
  return chain;
}

test('all 45 scopes have Cantonese UI labels in AgentConnections.tsx and non-Master roles never discover /master/*', () => {
  assert.equal(AGENT_SCOPES.length, 45);
  const uiSource = fs.readFileSync(path.join(process.cwd(), 'pages/AgentConnections.tsx'), 'utf8');
  for (const scope of AGENT_SCOPES) {
    assert.ok(uiSource.includes(`'${scope}':`), `Missing UI label for scope ${scope}`);
  }
  for (const principal of [
    makePrincipal('admin', 'main'),
    makePrincipal('admin', 'branch-2'),
    makePrincipal('admin', 'kwai-chung-wh'),
    makePrincipal('tutor', 'main'),
    makePrincipal('tutor', 'fortress-hill'),
    makePrincipal('trainee', 'main'),
  ]) {
    const ops = agentDiscovery(principal).operations;
    assert.ok(!ops.some((op) => op.path.startsWith('/master/')));
  }
});

test('main and fortress-hill tutors and admins share attendance and shift pools while other branches stay isolated', async () => {
  const fhTutor = makePrincipal('tutor', 'fortress-hill', 'branch', '炮台山分校');
  assert.deepEqual(fhTutor.scopeGrants?.['attendance:read']?.branchIds, ['fortress-hill', 'main']);
  assert.deepEqual(fhTutor.scopeGrants?.['shifts:write']?.branchIds, ['fortress-hill', 'main']);

  const db: AgentDatabase = {
    from(table: string) {
      if (table === 'users') {
        return mockQuery([
          { id: fhTutor.ownerId, username: 'tutor@fh', full_name: 'FH Tutor', role: 'tutor', branchId: 'fortress-hill' },
        ]);
      }
      if (table === 'branches') {
        return mockQuery([
          { id: 'main', name: '總校', type: 'main' },
          { id: 'fortress-hill', name: '炮台山分校', type: 'branch' },
        ]);
      }
      if (table === 'attendance_logs') {
        return mockQuery([
          { id: 'log-1', user_id: fhTutor.ownerId, branch_id: 'main', timestamp: '2026-12-10T09:00:00+08:00', action: 'IN' },
          { id: 'log-2', user_id: fhTutor.ownerId, branch_id: 'fortress-hill', timestamp: '2026-12-10T18:00:00+08:00', action: 'OUT' },
        ]);
      }
      if (table === 'tutor_shifts') {
        return mockQuery([
          {
            id: 'shift-main',
            tutor_id: fhTutor.ownerId,
            tutor_name: 'FH Tutor',
            branch_id: 'main',
            shift_date: '2026-12-15',
            start_time: '10:00',
            end_time: '14:00',
            status: 'pending',
          },
        ]);
      }
      throw new Error(`Unexpected table ${table}`);
    },
  };

  const attendance = await createAgentData(db, fhTutor).attendance({
    fromDate: '2026-12-01',
    toDate: '2026-12-31',
  });
  assert.equal(attendance.data.length, 2);

  const shifts = await createAgentSelfSchedule(db, fhTutor).shifts({
    fromDate: '2026-12-01',
    toDate: '2026-12-31',
  });
  assert.equal(shifts.data.length, 1);
  assert.equal(shifts.data[0].branch_id, 'main');

  // Fortress Hill tutor can submit a shift at main (shared pool), but NOT at tseung-kwan-o
  const submitDb: AgentDatabase = {
    from(table: string) {
      if (table === 'users')
        return mockQuery([
          { id: fhTutor.ownerId, username: 'tutor@fh', full_name: 'FH Tutor', role: 'tutor', branchId: 'fortress-hill' },
        ]);
      if (table === 'branches') return mockQuery([{ id: 'main', name: '總校', type: 'main' }]);
      if (table === 'tutor_shifts') return mockQuery([]);
      throw new Error(`Unexpected table ${table}`);
    },
  };
  const created = await createAgentSelfSchedule(submitDb, fhTutor).submitShift(
    { branchId: 'main', date: '2026-12-20', startTime: '10:00', endTime: '13:00', workType: 'teaching' },
    KEY,
  );
  assert.equal(created.confirmed, true);
  assert.equal(created.status, 'pending');

  await assert.rejects(
    createAgentWrites(submitDb, fhTutor).submitShift(
      { tutorId: fhTutor.ownerId, branchId: 'tseung-kwan-o', date: '2026-12-20', startTime: '10:00', endTime: '13:00', workType: 'teaching' },
      KEY,
    ),
    code('BRANCH_NOT_ALLOWED'),
  );
});

test('warehouse Admin reads Material and Part requests assigned to their warehouse without exposing student requests', async () => {
  const whAdmin = makePrincipal('admin', 'kwai-chung-wh', 'warehouse', '葵涌倉');
  const db: AgentDatabase = {
    from(table: string) {
      assert.equal(table, 'applications');
      return mockQuery([
        {
          id: 'MAT-1',
          type: 'Material',
          status: 'Partially Confirmed',
          fromBranchId: 'tseung-kwan-o',
          toBranchId: 'kwai-chung-wh',
          createdAt: '2026-12-10T03:00:00Z',
          items: [{ itemId: 'book-1', requestedQty: 5, confirmedQty: 5 }],
        },
      ]);
    },
  };
  const res = await createAgentData(db, whAdmin).requests({ requestId: 'MAT-1' });
  assert.equal(res.data.length, 1);
  assert.equal(res.data[0].id, 'MAT-1');

  await assert.rejects(
    createAgentData(db, whAdmin).requests({ type: 'Exam', requestId: 'EXAM-1' }),
    code('RESOURCE_FORBIDDEN'),
  );
});

test('Master cross-branch stock ledger works across all branches and warehouses while blocking non-Master roles', async () => {
  const master = makePrincipal('master', 'main');
  const admin = makePrincipal('admin', 'main');
  const db: AgentDatabase = {
    from(table: string) {
      if (table === 'users')
        return mockQuery([{ id: master.ownerId, role: 'master', branchId: 'main' }]);
      if (table === 'branches')
        return mockQuery([
          { id: 'main', type: 'main' },
          { id: 'kwai-chung-wh', type: 'warehouse' },
        ]);
      if (table === 'stock_movements')
        return mockQuery([
          {
            id: 'MOV-1',
            branch_id: 'kwai-chung-wh',
            item_id: 'item-1',
            type: 'Transfer Out',
            change: -5,
            result_qty: 95,
            date: '2026-12-10T05:00:00Z',
          },
        ]);
      if (table === 'inventory_items')
        return mockQuery([{ id: 'item-1', name: 'Robotics Kit', sku: 'RB-01:::meta', category: 'Textbook' }]);
      throw new Error(`Unexpected table ${table}`);
    },
  };
  const page = await readMasterStockLedger(db, master, {
    branchId: 'kwai-chung-wh',
    fromDate: '2026-12-01',
    toDate: '2026-12-31',
  });
  assert.equal(page.data.length, 1);
  assert.equal(page.data[0].branchId, 'kwai-chung-wh');
  assert.equal((page.data[0].item as any)?.sku, 'RB-01');
  await assert.rejects(
    readMasterStockLedger(db, admin, { fromDate: '2026-12-01', toDate: '2026-12-31' }),
    code('INSUFFICIENT_SCOPE'),
  );
});

test('application completion supports distribute for Account/Certificate/Exam and ship for HQ or Warehouse Material/Part', async () => {
  for (const type of ['Certificate', 'Exam']) {
    const app = {
      id: `${type}-1`,
      type,
      status: 'Partially Confirmed',
      fromBranchId: 'tko',
      toBranchId: 'main',
      items: [{ itemId: 'cat-1', requestedQty: 1, confirmedQty: 1, studentName: 'Alice' }],
    };
    assert.deepEqual(branchActions(app), ['distribute']);
    assert.deepEqual(branchPatch(app, { action: 'distribute' }), { status: 'Shipped' });
  }
  const matApp = {
    id: 'MAT-WH-1',
    type: 'Material',
    status: 'Partially Confirmed',
    fromBranchId: 'tko',
    toBranchId: 'kwai-chung-wh',
    items: [{ itemId: 'book-1', requestedQty: 3, confirmedQty: 3 }],
  };
  assert.deepEqual(branchActions(matApp), ['ship']);
  assert.deepEqual(branchPatch(matApp, { action: 'ship', trackingNumber: ' SF-12345 ' }), {
    status: 'Shipped',
    trackingNumber: 'SF-12345',
  });

  const master = makePrincipal('master', 'main');
  const reviewDb: AgentDatabase = {
    from() {
      throw new Error('Must use RPC');
    },
    rpc(name: string, args: any) {
      assert.equal(name, 'agent_master_application_action');
      return {
        async abortSignal() {
          if (!args.p_version) {
            return {
              data: {
                asOf: '2026-12-10T10:00:00Z',
                reviewer: 'Master',
                isHeadOfficeMaster: true,
                reviewerBranchId: 'main',
                warehouseBranchIds: ['kwai-chung-wh'],
                rows: [{ version: HASH, branchName: 'TKO', record: matApp }],
              },
            };
          }
          return {
            data: {
              confirmed: true,
              replayed: false,
              recordId: 'MAT-WH-1',
              branchId: 'tko',
              action: 'ship',
              status: 'Shipped',
              decidedAt: '2026-12-10T10:01:00Z',
              version: HASH,
              hash: args.p_hash,
              idempotencyKey: KEY,
              trackingNumber: 'SF-12345',
              movementIds: ['MOV-OUT-1', 'MOV-IN-1'],
            },
          };
        },
      };
    },
  };
  const review = createMasterReview(reviewDb, master, 'applications');
  const listed = await review.list({});
  assert.deepEqual(listed.data[0].allowedActions, ['ship']);
  const shipped = await review.decide(
    {
      recordId: 'MAT-WH-1',
      branchId: 'tko',
      version: HASH,
      confirm: true,
      decision: { action: 'ship', trackingNumber: 'SF-12345' },
    },
    KEY,
  );
  assert.equal(shipped.status, 'Shipped');
  assert.equal(shipped.trackingNumber, 'SF-12345');
  assert.deepEqual(shipped.movementIds, ['MOV-OUT-1', 'MOV-IN-1']);
});

test('staff workflows enforce personal scopes and roles for self-leave, shift withdrawal, branch shift review and HQ review', async () => {
  const tutor = makePrincipal('tutor', 'main');
  const hqAdmin = makePrincipal('admin', 'main');
  const branchAdmin = makePrincipal('admin', 'branch-2');
  const calls: any[] = [];
  const db: AgentDatabase = {
    from() {
      throw new Error('RPC expected');
    },
    rpc(name, args) {
      calls.push({ name, args });
      return {
        async abortSignal() {
          return { data: { confirmed: true, replayed: false, mode: args.p_mode } };
        },
      };
    },
  };

  const tutorWf = createAgentStaffWorkflows(db, tutor);
  const leaveRes = await tutorWf.requestMyLessonLeave('sess-1', { role: 'main', confirmLeave: true }, KEY);
  assert.equal(leaveRes.confirmed, true);
  const withdrawRes = await tutorWf.withdrawMyPendingShift('shift-1', { confirmWithdraw: true }, KEY);
  assert.equal(withdrawRes.confirmed, true);
  await assert.rejects(
    tutorWf.reviewBranchShift('shift-1', { confirm: true, decision: { action: 'reject' } }, KEY),
    code('INSUFFICIENT_SCOPE'),
  );

  const adminWf = createAgentStaffWorkflows(db, hqAdmin);
  const shiftReview = await adminWf.reviewBranchShift(
    'shift-2',
    {
      confirm: true,
      decision: {
        action: 'approve',
        approvedStartTime: '10:00',
        approvedEndTime: '13:00',
        approvedWorkType: 'teaching',
        adminNote: 'OK',
      },
    },
    KEY,
  );
  assert.equal(shiftReview.confirmed, true);
  assert.match(calls.at(-1)!.args.p_args.encodedNoteTemplate, /\[APPROVED_WORK_TYPE:teaching\]/);

  const hqReview = await adminWf.reviewHeadOfficeApplication(
    'APP-HQ-1',
    { confirm: true, decision: { action: 'approve', referenceId: 'HQ-INV-1' } },
    KEY,
  );
  assert.equal(hqReview.confirmed, true);

  await assert.rejects(
    createAgentStaffWorkflows(db, branchAdmin).reviewHeadOfficeApplication(
      'APP-HQ-1',
      { confirm: true, decision: { action: 'confirm_payment' } },
      KEY,
    ),
    code('INSUFFICIENT_SCOPE'),
  );
});

test('logistics module redacts distribution passwords, hides accountLoginId from tutors, blocks recovery rows and handles transfers and sales', async () => {
  const admin = makePrincipal('admin', 'main');
  const tutor = makePrincipal('tutor', 'main');
  const master = makePrincipal('master', 'main');
  const recorder = { filters: [] as any[], selected: '' };
  let rpcAttempt = 0;

  const makeDb = (principal: AgentPrincipal): AgentDatabase => ({
    from(table: string) {
      if (table === 'users')
        return mockQuery([
          {
            id: principal.ownerId,
            username: 'user',
            full_name: 'User',
            role: principal.ownerRole,
            branchId: 'main',
          },
        ]);
      if (table === 'branches') return mockQuery([{ id: 'main', name: '總校', type: 'main' }]);
      if (table === 'distribution_records')
        return mockQuery(
          [
            {
              id: 'DIST-1',
              studentName: 'Leo',
              orderId: 'ACC-1',
              application_id: 'ACC-1',
              item_id: 'item-acc',
              branch_id: 'main',
              qty: 1,
              status: 'Pending',
              created_at: '2026-12-10T01:00:00Z',
              account_user: 'CA-leo-ymt',
              account_pass: 'TOP-SECRET-PASS',
            },
          ],
          recorder,
        );
      if (table === 'inventory_items')
        return mockQuery([{ id: 'item-acc', name: 'CodeCombat', sku: 'CC-1', category: 'Account' }]);
      throw new Error(`Unexpected table ${table}`);
    },
    rpc(name: string, args: any) {
      return {
        async abortSignal() {
          if (name === 'agent_master_stock_transfer' && args.p_mode === 'apply' && rpcAttempt++ === 0) {
            throw new Error('Network timeout');
          }
          if (name === 'agent_master_stock_transfer' && args.p_mode === 'reconcile') {
            return { data: { confirmed: true, replayed: true, movementOutIds: ['M1'], movementInIds: ['M2'] } };
          }
          return { data: { confirmed: true, replayed: false, rpc: name } };
        },
      };
    },
  });

  const adminDist = await createAgentLogistics(makeDb(admin), admin).listDistributions({});
  assert.ok(!recorder.selected.includes('account_pass'));
  assert.ok(!JSON.stringify(adminDist).includes('TOP-SECRET-PASS'));
  assert.equal(adminDist.data[0].accountLoginId, 'CA-leo-ymt');

  const tutorDist = await createAgentLogistics(makeDb(tutor), tutor).listDistributions({});
  assert.equal('accountLoginId' in tutorDist.data[0], false);
  assert.ok(!JSON.stringify(tutorDist).includes('CA-leo-ymt'));

  await assert.rejects(
    createAgentLogistics(makeDb(tutor), tutor).confirmDistributionHandover('DIST-REC-123', { confirmHandover: true }, KEY),
    code('RECOVERY_RECORD_LOCKED'),
  );
  const handover = await createAgentLogistics(makeDb(tutor), tutor).confirmDistributionHandover(
    'DIST-1',
    { remarks: 'Picked up by parent', confirmHandover: true },
    KEY,
  );
  assert.equal(handover.confirmed, true);

  const transfer = await createAgentLogistics(makeDb(master), master).applyStockTransfer(
    {
      fromBranchId: 'kwai-chung-wh',
      toBranchId: 'main',
      items: [{ itemId: 'book-1', quantity: 5 }],
      reason: 'Weekly replenishment',
      version: HASH,
      confirm: true,
    },
    KEY,
  );
  assert.equal(transfer.replayed, true);

  const sale = await createAgentLogistics(makeDb(admin), admin).recordMaterialSale(
    {
      studentName: 'Chan Tai Man',
      orderId: 'INV-2026-01',
      items: [{ itemId: 'book-1', quantity: 1 }],
      confirmSale: true,
    },
    KEY,
  );
  assert.equal(sale.confirmed, true);
});

test('competitions and demo assets modules project clean DTOs, normalize return dates and enforce permissions', async () => {
  const admin = makePrincipal('admin', 'main');
  const master = makePrincipal('master', 'main');
  const tutor = makePrincipal('tutor', 'main');
  let lastAssetArgs: any = null;

  const db: AgentDatabase = {
    from(table: string) {
      if (table === 'users')
        return mockQuery([
          { id: admin.ownerId, role: 'admin', branchId: 'main' },
          { id: tutor.ownerId, role: 'tutor', branchId: 'main' },
        ]);
      if (table === 'branches') return mockQuery([{ id: 'main', name: '總校', type: 'main' }]);
      if (table === 'competitions')
        return mockQuery([
          {
            id: 'COMP-1',
            title: 'AI Challenge 2027',
            deadline: '2027-02-01',
            fee: 380,
            quota: 50,
            custom_fields: {
              prefix: 'AIC',
              open_date: '2026-12-01',
              is_archived: false,
              fields: [{ id: 'grade', label: '年級', type: 'select', required: true, options: ['P4', 'P5'] }],
            },
          },
          {
            id: 'COMP-OLD',
            title: 'Archived Cup',
            deadline: '2025-01-01',
            fee: 0,
            quota: 10,
            custom_fields: { is_archived: true, fields: [] },
          },
        ]);
      if (table === 'competition_registrations')
        return mockQuery([
          {
            id: 'REG-1',
            competition_id: 'COMP-1',
            branch_id: 'main',
            student_name: 'Chloe',
            field_data: { competition_number: 'AIC-0001', values: { grade: 'P5' } },
            status: 'Pending',
            reference_id: null,
          },
        ]);
      if (table === 'demo_assets')
        return mockQuery([
          {
            id: ASSET_UUID,
            code: 'KIT-01',
            qr_code: 'KIT-01',
            name: 'Spike Prime Set',
            type: 'kit',
            status: 'available',
            branch_id: 'main',
            current_location: '總校',
            expected_return_date: null,
          },
        ]);
      if (table === 'demo_asset_logs')
        return mockQuery([
          {
            id: 'LOG-1',
            asset_id: ASSET_UUID,
            code: 'KIT-01',
            from_location: '總校',
            to_location: 'School Demo',
            from_status: 'available',
            to_status: 'available',
            operator: 'Tutor',
            timestamp: '10/12/2026 10:00',
          },
        ]);
      throw new Error(`Unexpected table ${table}`);
    },
    rpc(name: string, args: any) {
      lastAssetArgs = { name, args };
      return {
        async abortSignal() {
          if (name === 'agent_competition_action' && args.p_mode === 'list_review') {
            return {
              data: {
                asOf: '2026-12-10T10:00:00Z',
                rows: [
                  {
                    version: HASH,
                    competitionTitle: 'AI Challenge 2027',
                    branchName: '總校',
                    record: {
                      id: 'REG-1',
                      competition_id: 'COMP-1',
                      branch_id: 'main',
                      student_name: 'Chloe',
                      field_data: { competition_number: 'AIC-0001', values: { grade: 'P5' } },
                      status: 'Pending',
                    },
                  },
                ],
                nextOffset: null,
              },
            };
          }
          return { data: { confirmed: true, replayed: false } };
        },
      };
    },
  };

  const comps = await createAgentCompetitions(db, admin).listCompetitions({});
  assert.equal(comps.data.length, 1);
  assert.equal(comps.data[0].prefix, 'AIC');
  assert.equal((comps.data[0].customFields as any[]).length, 1);

  const regs = await createAgentCompetitions(db, admin).listRegistrations({});
  assert.equal(regs.data[0].competitionNumber, 'AIC-0001');
  assert.deepEqual(regs.data[0].fieldValues, { grade: 'P5' });

  const masterQueue = await createAgentCompetitions(db, master).masterListRegistrations({});
  assert.deepEqual(masterQueue.data[0].allowedActions, ['approve']);

  const assets = await createAgentDemoAssets(db, tutor).listAssets({});
  assert.equal(assets.data.length, 1);
  assert.equal(assets.data[0].code, 'KIT-01');

  const logs = await createAgentDemoAssets(db, tutor).listLogs({});
  assert.equal(logs.data.length, 1);

  const checkout = await createAgentDemoAssets(db, tutor).checkoutAsset(
    ASSET_UUID,
    { toLocation: 'St. Paul Primary', expectedReturnDate: '2026-12-22', confirmCheckout: true },
    KEY,
  );
  assert.equal(checkout.confirmed, true);
  assert.equal(lastAssetArgs.args.p_args.expectedReturnDate, '22/12/2026');
});
