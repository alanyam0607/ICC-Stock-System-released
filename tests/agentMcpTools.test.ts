import test from 'node:test';
import assert from 'node:assert/strict';
import { agentDiscovery } from '../lib/agentOpenApi';
import { AgentApiError, type AgentPrincipal } from '../lib/agentTypes';
import { deriveAgentUserPolicy } from '../lib/agentUserAccess';
import { listAgentTools, planAgentTool } from '../lib/agentMcpTools';

function personal(role: 'master' | 'admin' | 'tutor' | 'trainee'): AgentPrincipal {
  const user = { id: 'fixture-owner', username: 'fixture', fullName: 'Fixture', role, branchId: 'main' };
  return {
    ...deriveAgentUserPolicy(user, { id: 'main', name: 'Main', type: 'main' }),
    id: 'fixture-key',
    ownerId: user.id,
    ownerRole: role,
  };
}
const master = personal('master');
const key = 'fixture-intent-key-001';
const hash = 'a'.repeat(64);
const code = (value: string) => (error: unknown) => error instanceof AgentApiError && error.code === value;
const plan = (name: string, args: unknown, principal = master) => planAgentTool(principal, name, args);

test('every discovered operation has an exact operationId tool and role/scopes are evaluated again on every call', () => {
  for (const principal of [
    master,
    personal('admin'),
    personal('tutor'),
    personal('trainee'),
    { id: 'legacy', scopes: master.scopes, branchIds: ['*'], userIds: ['*'] } as AgentPrincipal,
  ]) {
    const operations = agentDiscovery(principal).operations;
    const tools = listAgentTools(principal);
    assert.deepEqual(
      tools.map((tool) => tool.name),
      operations.map((operation) => operation.operationId),
    );
    assert.equal(new Set(tools.map((tool) => tool.name)).size, tools.length);
    for (const tool of tools) {
      assert.equal(tool.inputSchema.type, 'object');
      assert.equal(tool.inputSchema.additionalProperties, false);
      assert.ok(
        !['url', 'headers', 'method', 'authorization'].some((name) => name in tool.inputSchema.properties),
      );
      assert.ok(tool.description.length > 0);
    }
  }
  assert.ok(!listAgentTools(personal('tutor')).some((tool) => tool.name.startsWith('master')));
  assert.ok(!listAgentTools(personal('trainee')).some((tool) => tool.name === 'listInventory'));
  const changed = personal('master');
  assert.ok(listAgentTools(changed).some((tool) => tool.name === 'submitMyExpense'));
  changed.scopes = ['directory:read'];
  assert.throws(() => plan('submitMyExpense', {}, changed), code('MCP_TOOL_UNAVAILABLE'));
  assert.throws(() => plan('not-a-real-tool', {}), code('MCP_TOOL_UNAVAILABLE'));
});

test('dynamic stock action schemas and nested business contracts remain intact and cannot be mutated through tools/list', () => {
  const restockOnly = { ...master, scopes: master.scopes.filter((scope) => scope !== 'stock-adjust:write') };
  const tools = listAgentTools(restockOnly);
  const stock = tools.find((tool) => tool.name === 'applyMasterStockChange')!;
  assert.deepEqual(
    stock.inputSchema.properties.body.oneOf.map((s: any) => s.properties.action.const),
    ['restock'],
  );
  assert.ok(!stock.inputSchema.required.includes('confirm'));
  const course = tools.find((tool) => tool.name === 'previewSchoolCourseChange')!;
  assert.ok(course.inputSchema.properties.body.properties.change.oneOf[1].properties.sessions.oneOf);
  const progress = tools.find((tool) => tool.name === 'updateCourseProgress')!;
  assert.equal(progress.inputSchema.properties.body.allOf.length, 2);
  stock.inputSchema.properties.body.oneOf[0].properties.action.const = 'caller-overwrite';
  const again = listAgentTools(restockOnly).find((tool) => tool.name === 'applyMasterStockChange')!;
  assert.equal(again.inputSchema.properties.body.oneOf[0].properties.action.const, 'restock');
});

test('all GET tools remain usable including original-key PDF retrieval and safe encoded path/query values', () => {
  for (const operation of agentDiscovery(master).operations.filter((operation) => operation.method === 'GET')) {
    if (operation.path.startsWith('/master/reports/')) {
      const query =
        operation.operationId === 'exportMasterShiftRoster'
          ? { branchId: 'hq', fromDate: '2027-01-01', toDate: '2027-01-31' }
          : { branchId: 'hq' };
      const report = plan(operation.operationId, { query });
      assert.equal(report.method, 'GET');
      assert.ok(report.url.startsWith(operation.path + '?branchId=hq'));
      continue;
    }
    const args =
      operation.operationId === 'downloadMySubmittedExpensePdf'
        ? { path: { id: 'claim-1' }, idempotencyKey: key }
        : {};
    const result = plan(operation.operationId, args);
    assert.equal(result.method, 'GET');
    assert.equal(result.body, undefined);
    assert.equal(result.url, operation.path.replace('{id}', 'claim-1'));
  }
  const result = plan('listUsers', { query: { userId: 'exact:A/B ?#香港', limit: 5, offset: 0 } });
  const url = new URL('https://example.test/api/agent/v1' + result.url);
  assert.equal(url.pathname, '/api/agent/v1/users');
  assert.equal(url.searchParams.get('userId'), 'exact:A/B ?#香港');
  assert.equal(url.searchParams.get('limit'), '5');
  const pdf = plan('downloadMySubmittedExpensePdf', { path: { id: 'CLM/A ?#' }, idempotencyKey: key });
  assert.equal(pdf.url, '/me/expenses/CLM%2FA%20%3F%23/pdf');
  assert.equal(pdf.idempotencyKey, key);
  assert.equal(pdf.mimeType, undefined);
});

test('every mutation workflow has a bounded static request plan without changing its business payload', () => {
  const shift = { date: '2026-12-15', startTime: '10:00', endTime: '12:00', workType: 'teaching' };
  const courseChange = { action: 'edit', sessions: { ids: ['session-1'], patch: { title: 'Lesson' } } };
  const stock = { action: 'restock', branchId: 'main', itemId: 'book', quantity: 2, reason: 'Restock' };
  const media = {
    base64: 'AQID',
    mimeType: 'image/png',
    confirmPublicHosting: true,
    confirm: true,
    idempotencyKey: key,
  };
  const cases: Record<string, any> = {
    checkInMyLesson: { path: { id: 'session-1' }, body: { confirmArrived: true }, confirm: true },
    submitMyShift: { body: shift, confirm: true, idempotencyKey: key },
    submitMyExpense: {
      body: {
        title: 'Travel',
        category: '交通費',
        amount: 12.5,
        receiptType: 'physical',
        receiptUrl: 'https://example.test/receipt.png',
      },
      confirm: true,
      idempotencyKey: key,
    },
    uploadMyExpenseReceipt: media,
    uploadCoursePhoto: { ...media, path: { id: 'session-1' }, query: { tutorId: 'fixture-owner' } },
    submitPartRequest: { body: { items: [{ itemId: 'part', quantity: 1 }] }, confirm: true, idempotencyKey: key },
    masterDecide_applications: {
      body: {
        branchId: 'branch',
        recordId: 'app',
        version: hash,
        confirm: true,
        decision: { action: 'confirm_payment' },
      },
      idempotencyKey: key,
    },
    masterDecide_expenses: {
      body: {
        branchId: 'branch',
        recordId: 'claim',
        version: hash,
        confirm: true,
        decision: { action: 'approve' },
      },
    },
    masterDecide_shifts: {
      body: {
        branchId: 'branch',
        recordId: 'shift',
        version: hash,
        confirm: true,
        decision: { action: 'reject', reason: 'Unavailable' },
      },
    },
    previewMasterStockChange: { body: stock },
    applyMasterStockChange: { body: { ...stock, version: hash, confirm: true }, idempotencyKey: key },
    previewSchoolCourseChange: { body: { courseId: 'course', change: courseChange }, idempotencyKey: key },
    requestMasterCourseLeave: {
      body: {
        courseId: 'course',
        sessionId: 'session',
        tutorId: 'tutor',
        version: hash,
        role: 'main',
        confirm: true,
      },
    },
    applySchoolCourseChange: {
      body: { courseId: 'course', version: hash, planHash: hash, change: courseChange, confirm: true },
    },
    submitAccountRequest: {
      body: { items: [{ itemId: 'account', studentName: 'Student', quantity: 1 }] },
      confirm: true,
      idempotencyKey: key,
    },
    submitCertificateApplication: {
      body: {
        items: [
          {
            itemId: 'certificate',
            studentName: 'Student',
            completionDate: '2026-12-01',
            expectedDate: '2026-12-15',
          },
        ],
      },
      confirm: true,
      idempotencyKey: key,
    },
    submitExamApplication: {
      body: { kind: 'TQUK', items: [{ enLastName: 'TEST', enFirstName: 'STUDENT', courseName: 'Course' }] },
      confirm: true,
      idempotencyKey: key,
    },
    requestTqukExamDate: {
      path: { id: 'app-1' },
      body: { expectedItemsHash: hash, examDate: '15/12/2026', examTime: '10:00' },
      confirm: true,
    },
    submitShift: {
      body: { ...shift, tutorId: 'fixture-owner', branchId: 'main' },
      confirm: true,
      idempotencyKey: key,
    },
    createMaterialRequest: {
      body: {
        userId: 'fixture-owner',
        fromBranchId: 'branch',
        toBranchId: 'main',
        items: [{ itemId: 'book', quantity: 1 }],
      },
      confirm: true,
      idempotencyKey: key,
    },
    updateCourseProgress: {
      path: { id: 'session-1' },
      body: {
        tutorId: 'fixture-owner',
        expectedProgressNote: null,
        progressNote: null,
        appendPhotos: ['https://i.ibb.co/photo.png'],
        confirmPublicSharing: true,
      },
      confirm: true,
    },
    requestMyLessonLeave: {
      path: { id: 'session-1' },
      body: { role: 'main', confirmLeave: true },
      confirm: true,
      idempotencyKey: key,
    },
    withdrawMyPendingShift: {
      path: { id: 'shift-1' },
      body: { confirmWithdraw: true },
      confirm: true,
      idempotencyKey: key,
    },
    reviewBranchShift: {
      path: { id: 'shift-1' },
      body: {
        confirm: true,
        decision: {
          action: 'approve',
          approvedStartTime: '10:00',
          approvedEndTime: '12:00',
          approvedWorkType: 'teaching',
        },
      },
      idempotencyKey: key,
    },
    reviewHeadOfficeApplication: {
      path: { id: 'app-1' },
      body: { confirm: true, decision: { action: 'approve', referenceId: 'INV-HQ-1' } },
      idempotencyKey: key,
    },
    confirmDistributionHandover: {
      path: { id: 'dist-1' },
      body: { confirmHandover: true },
      confirm: true,
      idempotencyKey: key,
    },
    previewMasterStockTransfer: {
      body: {
        fromBranchId: 'kwai-chung-wh',
        toBranchId: 'main',
        items: [{ itemId: 'book', quantity: 2 }],
        reason: 'Restock branch',
      },
    },
    applyMasterStockTransfer: {
      body: {
        fromBranchId: 'kwai-chung-wh',
        toBranchId: 'main',
        items: [{ itemId: 'book', quantity: 2 }],
        reason: 'Restock branch',
        version: hash,
        confirm: true,
      },
      idempotencyKey: key,
    },
    recordMaterialSale: {
      body: {
        branchId: 'main',
        studentName: 'Student',
        orderId: 'INV-001',
        items: [{ itemId: 'book', quantity: 1 }],
        confirmSale: true,
      },
      confirm: true,
      idempotencyKey: key,
    },
    submitCompetitionRegistration: {
      body: {
        competitionId: 'comp-1',
        branchId: 'main',
        studentName: 'Student',
        confirmRegistration: true,
      },
      confirm: true,
      idempotencyKey: key,
    },
    masterDecide_competitions: {
      body: {
        recordId: 'reg-1',
        branchId: 'main',
        version: hash,
        confirm: true,
        decision: { action: 'confirm_payment' },
      },
      idempotencyKey: key,
    },
    checkoutDemoAsset: {
      path: { id: '00000000-0000-4000-8000-000000000001' },
      body: { toLocation: 'St. Mary School', confirmCheckout: true },
      confirm: true,
      idempotencyKey: key,
    },
    returnDemoAsset: {
      path: { id: '00000000-0000-4000-8000-000000000001' },
      body: { confirmReturn: true },
      confirm: true,
      idempotencyKey: key,
    },
  };
  const operations = agentDiscovery(master).operations.filter((operation) => operation.method !== 'GET');
  assert.deepEqual(Object.keys(cases).sort(), operations.map((operation) => operation.operationId).sort());
  for (const operation of operations) {
    const args = cases[operation.operationId];
    const original = structuredClone(args);
    const result = plan(operation.operationId, args);
    assert.equal(result.method, operation.method);
    assert.ok(result.url.startsWith('/'));
    assert.ok(!result.url.startsWith('//'));
    if (args.base64) {
      assert.ok(Buffer.isBuffer(result.body));
      assert.deepEqual(result.body, Buffer.from([1, 2, 3]));
    } else {
      assert.deepEqual(result.body, args.body);
      assert.notEqual(result.body, args.body);
    }
    assert.deepEqual(args, original);
  }
});

test('confirmation cannot be bypassed or injected, and preview plans do not pretend to apply changes', () => {
  for (const confirm of [undefined, false, 'true', 1])
    assert.throws(
      () =>
        plan('submitMyShift', { body: {}, idempotencyKey: key, ...(confirm === undefined ? {} : { confirm }) }),
      code('MCP_INVALID_ARGUMENTS'),
    );
  assert.throws(
    () =>
      plan('masterDecide_applications', {
        body: { confirm: false, decision: { action: 'approve' } },
        confirm: true,
      }),
    code('MCP_INVALID_ARGUMENTS'),
  );
  assert.throws(
    () => plan('masterDecide_applications', { body: { confirm: true, decision: { action: 'confirm_payment' } } }),
    code('MCP_INVALID_ARGUMENTS'),
  );
  assert.throws(
    () =>
      plan('masterDecide_applications', {
        body: { confirm: true, decision: { action: 'fill_credentials', items: [] } },
      }),
    code('MCP_INVALID_ARGUMENTS'),
  );
  assert.doesNotThrow(() =>
    plan('masterDecide_applications', { body: { confirm: true, decision: { action: 'approve' } } }),
  );
  for (const name of ['previewMasterStockChange', 'previewSchoolCourseChange']) {
    const tool = listAgentTools(master).find((tool) => tool.name === name)!;
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.ok(!tool.inputSchema.required.includes('confirm'));
  }
  const body = { note: 'business rules remain REST authoritative', unsupportedBusinessField: 'REST rejects this' };
  assert.deepEqual(plan('submitMyShift', { body, confirm: true, idempotencyKey: key }).body, body);
});

test('path, query and header injection plus invalid transport values fail without echoing secrets', () => {
  for (const args of [
    null,
    [],
    { url: 'https://attacker.test' },
    { headers: { Authorization: 'secret' } },
    { method: 'DELETE' },
    { query: { secret: 'private-token' } },
    { query: { limit: '1' } },
    { query: { limit: 101 } },
    { query: { userId: ['a', 'b'] } },
    { query: { userId: 'line\nbreak' } },
    { query: { userId: '\uD800' } },
    { path: { id: 'unused' } },
  ])
    assert.throws(
      () => plan('listUsers', args),
      (error) => code('MCP_INVALID_ARGUMENTS')(error) && !String(error).includes('private-token'),
    );
  for (const id of ['.', '..', '', null])
    assert.throws(
      () => plan('downloadMySubmittedExpensePdf', { path: { id }, idempotencyKey: key }),
      code('MCP_INVALID_ARGUMENTS'),
    );
  for (const idempotencyKey of ['', 'short', 'x'.repeat(129), 'contains.dot-0123456789', ['x']])
    assert.throws(
      () => plan('downloadMySubmittedExpensePdf', { path: { id: 'claim' }, idempotencyKey }),
      code('MCP_INVALID_ARGUMENTS'),
    );
  const cyclic: any = {};
  cyclic.self = cyclic;
  for (const body of [
    cyclic,
    { value: undefined },
    { value: NaN },
    { value: 1n },
    { value: new Date() },
    { value: () => 'x' },
  ])
    assert.throws(
      () => plan('submitMyShift', { body, confirm: true, idempotencyKey: key }),
      code('MCP_INVALID_ARGUMENTS'),
    );
});

test('regular JSON byte limits are UTF-8 accurate and returned body is detached', () => {
  const overhead = Buffer.byteLength(JSON.stringify({ text: '' }));
  const body = { text: 'x'.repeat(64 * 1024 - overhead) };
  const result: any = plan('submitMyShift', { body, confirm: true, idempotencyKey: key });
  assert.equal(Buffer.byteLength(JSON.stringify(result.body)), 64 * 1024);
  body.text = 'changed later';
  assert.notEqual(result.body.text, body.text);
  assert.throws(
    () => plan('submitMyShift', { body: { text: 'x'.repeat(64 * 1024) }, confirm: true, idempotencyKey: key }),
    code('BODY_TOO_LARGE'),
  );
  assert.throws(
    () => plan('submitMyShift', { body: { text: '港'.repeat(22_000) }, confirm: true, idempotencyKey: key }),
    code('BODY_TOO_LARGE'),
  );
});

test('image plans require separate public consent, canonical base64 and permitted MIME and enforce decoded 5 MiB', () => {
  const args = {
    base64: 'AQID',
    mimeType: 'image/png',
    confirmPublicHosting: true,
    confirm: true,
    idempotencyKey: key,
  };
  for (const change of [
    { confirmPublicHosting: false },
    { confirm: false },
    { mimeType: 'application/pdf' },
    { base64: 'data:image/png;base64,AQID' },
    { base64: 'AQID\n' },
    { base64: 'AQI' },
    { base64: 'AB==' },
    { base64: '' },
    { body: {} },
  ])
    assert.throws(() => plan('uploadMyExpenseReceipt', { ...args, ...change }), code('MCP_INVALID_ARGUMENTS'));
  assert.throws(
    () => plan('uploadCoursePhoto', { ...args, path: { id: 'session-1' } }),
    code('MCP_INVALID_ARGUMENTS'),
  );
  const exact = Buffer.alloc(5 * 1024 * 1024, 1);
  const result = plan('uploadMyExpenseReceipt', { ...args, base64: exact.toString('base64') });
  assert.equal((result.body as Buffer).length, exact.length);
  assert.equal(result.mimeType, 'image/png');
  assert.throws(
    () => plan('uploadMyExpenseReceipt', { ...args, base64: Buffer.alloc(exact.length + 1).toString('base64') }),
    code('BODY_TOO_LARGE'),
  );
});

test('MCP tool descriptions document accountLoginId and studentName across application read tools', () => {
  const tools = new Map(listAgentTools(master).map((tool) => [tool.name, tool]));
  for (const name of [
    'masterList_applications',
    'listMaterialRequests',
    'listExamApplications',
    'listAccountRequests',
    'listCertificateApplications',
  ]) {
    const tool = tools.get(name);
    assert.ok(tool, `expected tool ${name}`);
    assert.match(tool.description, /accountLoginId/, `${name} description should document accountLoginId`);
  }
  assert.match(tools.get('listMaterialRequests')!.description, /studentName/);
});
