import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { transformSync } from 'esbuild';

function handler(file: URL, name: string, sandbox: Record<string, any>) {
  const source = fs.readFileSync(file, 'utf8');
  const tree = ts.createSourceFile(file.pathname, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration: string | undefined;
  let componentUserBound = false;
  function walk(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === name) declaration = node.getText(tree);
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(tree) === 'Transfer' &&
      node.initializer &&
      ts.isArrowFunction(node.initializer)
    ) {
      const binding = node.initializer.parameters[0]?.name;
      componentUserBound =
        !!binding &&
        ts.isObjectBindingPattern(binding) &&
        binding.elements.some((element) => element.name.getText(tree) === 'user');
    }
    ts.forEachChild(node, walk);
  }
  walk(tree);
  assert.ok(declaration, `actual ${name} handler exists`);
  if (name === 'processBatchSubmit')
    assert.ok(componentUserBound, 'Transfer receives user from the real component props');
  const code = transformSync(`const ${declaration};globalThis.handler=${name};`, {
    loader: 'tsx',
    target: 'es2022',
  }).code;
  vm.runInNewContext(code, sandbox);
  return sandbox.handler;
}

const roots = [new URL('../pages/', import.meta.url)];
const remake = new URL('../../codex-icc-stock/pages/', import.meta.url);
if (fs.existsSync(remake)) roots.push(remake);
for (const root of roots) {
  const label = root.pathname.includes('codex-icc-stock') ? 'remake' : 'production';
  const setup = () => {
    const notices: string[] = [];
    const writes: string[] = [];
    const sandbox: Record<string, any> = {
      UserRole: { MASTER: 'master' },
      user: { role: 'admin', branchId: 'home' },
      branch: { id: 'home' },
      notify: (message: string) => notices.push(message),
      supabase: {
        from() {
          writes.push('db');
          throw new Error('Unexpected database access');
        },
      },
      runStockOperation() {
        writes.push('operation');
        throw new Error('Unexpected stock operation');
      },
      getNowTimestamp() {
        writes.push('timestamp');
        throw new Error('Unexpected start of write workflow');
      },
    };
    return { sandbox, notices, writes };
  };

  test(`${label}: cross-branch transfer stops before any read, receipt or stock write`, async () => {
    for (const mode of ['transfer', 'pickup', 'return', 'restock']) {
      const f = setup();
      Object.assign(f.sandbox, { mode, batchItems: [{ itemId: 'book', qty: 1, restockTo: 'other' }] });
      const submit = handler(new URL('Transfer.tsx', root), 'processBatchSubmit', f.sandbox);
      assert.equal(await submit(), false);
      assert.equal(f.writes.length, 0);
      assert.match(f.notices[0], /Master/);
    }
  });

  test(`${label}: non-Master shipment cannot update the application before a forbidden second branch`, async () => {
    const f = setup();
    const app = { id: 'app', fromBranchId: 'home', toBranchId: 'other' };
    if (label === 'production') {
      const submit = handler(new URL('Applications.tsx', root), 'executeShip', f.sandbox);
      assert.equal(await submit(app, [{ itemId: 'book', confirmedQty: 1 }], []), false);
      assert.match(f.notices[0], /尚未更新/);
    } else {
      const submit = handler(new URL('Applications.tsx', root), 'saveApplicationOperation', f.sandbox);
      await assert.rejects(
        submit(app, {}, { status: 'Shipped' }, { stockChanges: [{ branchId: 'home' }, { branchId: 'other' }] }),
        /尚未更新/,
      );
    }
    assert.equal(f.writes.length, 0);
  });

  test(`${label}: partial TQUK exam request preserves the original students before split insert`, async () => {
    const f = setup();
    let modal: any;
    Object.assign(f.sandbox, {
      applications: [
        {
          id: 'app',
          status: 'Completed',
          items: [
            { studentName: 'Fixture A', expectedCompletionDate: '2026-12-01' },
            { studentName: 'Fixture B', expectedCompletionDate: '2026-12-01' },
          ],
        },
      ],
      selectedStudents: { app: [0] },
      examDates: [{ date_str: '2026-12-20' }],
      parseDateString: (value: string) => new Date(value),
      showModal: (value: any) => {
        modal = value;
      },
    });
    const submit = handler(new URL('TQUKApps.tsx', root), 'handleApplyForExam', f.sandbox);
    submit('app');
    assert.ok(modal);
    assert.equal(await modal.onConfirm({ examDate: '2026-12-20', examTime: '12:00' }), false);
    assert.equal(f.writes.length, 0);
    assert.equal(f.sandbox.applications[0].items.length, 2);
    assert.match(f.notices[0], /原有學生紀錄尚未變更/);
  });
}
