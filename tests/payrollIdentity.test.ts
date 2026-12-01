import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { transformSync } from 'esbuild';
import { createPayrollTutorResolver, isPayrollIdentityReference } from '../lib/payrollIdentity';
import { UserRole, type User } from '../types';

// Execute the actual audit calculation and actual school-payment arithmetic.
// AST extraction deliberately avoids importing either page's live DB singleton.
function declarations(path: string, required: readonly string[]) {
  const source = fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = new Map<string, string>();
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && required.includes(node.name.getText(tree))) {
      const name = node.name.getText(tree);
      assert.equal(found.has(name), false, `unique extracted declaration: ${name}`);
      found.set(name, `const ${node.getText(tree)};`);
    }
    if (ts.isFunctionDeclaration(node) && node.name && required.includes(node.name.text)) {
      found.set(node.name.text, node.getText(tree).replace(/^export\s+/, ''));
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  for (const name of required) assert.ok(found.has(name), `actual ${path} must declare ${name}`);
  return [...found.values()].join('\n');
}

const code = transformSync([
  declarations('../pages/SchoolCourses.tsx', ['getAssistantTutors', 'calculateTutorPayment']),
  declarations('../pages/PayrollAudit.tsx', ['round2', 'formatMoney', 'isLinkedMain', 'isBranchMatch',
    'findUserForLog', 'isDateInSelectedMonth', 'isLogInSelectedMonth', 'payrollTutorResolver',
    'isValidId', 'isTutorMatch', 'computeAuditList']),
  'globalThis.audit = computeAuditList;',
].join('\n'), { loader: 'tsx', target: 'es2022' }).code;

const profile = (id: string, values: Partial<User> = {}): User => ({
  id, username: `${id}-login`, role: UserRole.TUTOR, branchId: 'main',
  tutorId: '/', fullName: '/', teachingRate: 200, adminRate: 0, ...values,
});
const incidentRoster = () => [profile('jesse-id', { username: 'Jesse' }),
  ...Array.from({ length: 5 }, (_, index) => profile(`unassigned-${index + 1}`))];
const lesson = (values: Record<string, unknown> = {}) => ({
  id: 'november-lesson', course_id: 'course-1', course_name: 'Synthetic school lesson',
  session_date: '2026-11-18', start_time: '15:00', end_time: '16:30',
  base_duration: 1.5, meal_break_duration: 0,
  main_tutor_id: 'jesse-id', main_tutor_status: 'assigned',
  main_tutor_rate: 200, main_tutor_hour_subsidy: 0.5,
  main_tutor_rate_subsidy: 0, main_tutor_extra_subsidy: 0,
  assistant_tutors: [], assistant_tutor_status: 'not_needed',
  is_checked_in: true, check_in_tutor_id: 'jesse-id', ...values,
});
function audit(options: { roster?: User[]; sessions?: any[]; claims?: any[]; month?: string; user?: User; filter?: string } = {}) {
  const user = options.user ?? profile('auditor', { role: UserRole.MASTER, fullName: 'Payroll reviewer', tutorId: 'AUDIT' });
  const sandbox: any = {
    createPayrollTutorResolver, isPayrollIdentityReference, UserRole,
    useMemo: (callback: () => unknown) => callback(),
    users: options.roster ?? incidentRoster(), user,
    branches: [{ id: 'main', name: 'Main' }, { id: 'fortress-hill', name: 'Fortress Hill' }],
    canAccess: true, isTutorRole: [UserRole.TUTOR, UserRole.TRAINEE].includes(user.role),
    showSchoolCourseSalary: true, selectedMonth: options.month ?? '2026-11',
    dbAttendanceLogs: [], dbExpenseClaims: options.claims ?? [], dbSchoolCourses: [],
    dbSchoolSessions: options.sessions ?? [lesson()],
  };
  vm.createContext(sandbox); vm.runInContext(code, sandbox);
  return JSON.parse(JSON.stringify(sandbox.audit(options.filter ?? 'all'))) as any[];
}
function verifyJesseOnly(rows: any[], amount = 400) {
  assert.equal(rows.length, 6);
  for (const row of rows) {
    const assigned = row.user.id === 'jesse-id';
    assert.equal(row.schoolCourseCount, assigned ? 1 : 0, row.user.id);
    assert.equal(row.schoolCoursePay, assigned ? amount : 0, row.user.id);
    assert.equal(row.combinedPay, assigned ? amount : 0, row.user.id);
    assert.equal(row.schoolCourseSessions.length, assigned ? 1 : 0, row.user.id);
  }
  assert.equal(rows.reduce((total, row) => total + row.schoolCoursePay, 0), amount);
}

test('November incident: a Jesse-only lesson pays exactly one person $400, never five unassigned slash profiles', () => {
  const rows = audit(); verifyJesseOnly(rows);
  const jesse = rows.find(row => row.user.id === 'jesse-id');
  assert.equal(jesse.schoolCourseMins, 90);
  assert.equal(jesse.schoolCourseSubsidies, 100);
  assert.equal(jesse.schoolCourseSessions[0].role, '主教');
  assert.equal(jesse.schoolCourseSessions[0].totalPay, 400, '(1.5 + 0.5 allowance) × $200');
});

test('the actual audit remains correct with every tutor first in the roster and with reversed roster order', () => {
  const roster = incidentRoster();
  for (let index = 0; index < roster.length; index++) {
    const rotated = [...roster.slice(index), ...roster.slice(0, index)];
    verifyJesseOnly(audit({ roster: rotated }));
    verifyJesseOnly(audit({ roster: [...rotated].reverse() }));
  }
});

test('November and December lessons stay in their own month and an empty month creates no payable lessons', () => {
  const sessions = [lesson(), lesson({ id: 'december-lesson', session_date: '2026-12-03', base_duration: 2,
    main_tutor_rate: 150, main_tutor_hour_subsidy: 0 })];
  verifyJesseOnly(audit({ sessions, month: '2026-11' }));
  verifyJesseOnly(audit({ sessions, month: '2026-12' }), 300);
  const empty = audit({ sessions, month: '2026-10' });
  assert.ok(empty.every(row => row.schoolCourseCount === 0 && row.schoolCoursePay === 0));
});

test('a genuinely assigned assistant gets only assistant pay while the other four shared-placeholder profiles get zero', () => {
  const rows = audit({ sessions: [lesson({ assistant_tutor_status: 'assigned', assistant_tutors: [
    { id: 'slot-1', tutor_id: 'unassigned-1', status: 'assigned', rate: 80, hour_subsidy: 0.25 },
  ] })] });
  const main = rows.find(row => row.user.id === 'jesse-id');
  const assistant = rows.find(row => row.user.id === 'unassigned-1');
  assert.equal(main.schoolCoursePay, 400); assert.equal(main.schoolCourseCount, 1);
  assert.equal(assistant.schoolCoursePay, 140); assert.equal(assistant.schoolCourseCount, 1);
  assert.equal(assistant.schoolCourseSessions[0].role, '助教');
  assert.equal(assistant.schoolCourseSubsidies, 20);
  assert.ok(rows.filter(row => !['jesse-id', 'unassigned-1'].includes(row.user.id))
    .every(row => row.schoolCoursePay === 0 && row.schoolCourseCount === 0));
  assert.equal(rows.reduce((sum, row) => sum + row.combinedPay, 0), 540);
});

test('tutor self-view merges by canonical ID only, even if another earlier account has the same username or staff placeholder', () => {
  const roster = incidentRoster();
  roster[1] = { ...roster[1], username: 'Jesse' };
  const shuffled = [roster[1], ...roster.filter(row => row.id !== roster[1].id)];
  const rows = audit({ roster: shuffled, user: roster[0] });
  assert.equal(rows.length, 1); assert.equal(rows[0].user.id, 'jesse-id');
  assert.equal(rows[0].schoolCoursePay, 400);
  const unassigned = audit({ roster: shuffled, user: roster[2] });
  assert.equal(unassigned.length, 1); assert.equal(unassigned[0].user.id, roster[2].id);
  assert.equal(unassigned[0].schoolCoursePay, 0); assert.equal(unassigned[0].schoolCourseCount, 0);
});

test('a current tutor missing from the roster remains their own account instead of borrowing another slash profile', () => {
  const roster = incidentRoster();
  const rows = audit({ roster: roster.slice(1), user: roster[0] });
  assert.equal(rows.length, 1); assert.equal(rows[0].user.id, 'jesse-id'); assert.equal(rows[0].schoolCoursePay, 400);
});

test('a deleted tutor reconstructed from a historical claim retains school pay for the same canonical account ID', () => {
  const rows = audit({
    sessions: [lesson({ main_tutor_id: 'archived-tutor', check_in_tutor_id: 'archived-tutor' })],
    claims: [{ id: 'claim-history', applicant_id: 'archived-tutor', applicant_name: 'Archived Tutor',
      applicant_role: UserRole.TUTOR, branch_id: 'main', created_at: '2026-11-18T01:00:00Z',
      status: 'approved', amount: 50, title: 'Historical receipt' }],
  });
  const archived = rows.find(row => row.user.id === 'archived-tutor');
  assert.ok(archived, 'historical audit candidate is retained even without a current roster profile');
  assert.equal(archived.schoolCourseCount, 1); assert.equal(archived.schoolCoursePay, 400);
  assert.equal(archived.expenseClaimAmount, 50); assert.equal(archived.combinedPay, 450);
  assert.ok(rows.filter(row => row.user.id !== 'archived-tutor')
    .every(row => row.schoolCourseCount === 0 && row.schoolCoursePay === 0));
});

test('an exact canonical account ID wins over aliases while cross-field alias collisions stay unresolved', () => {
  const owner = profile('canonical-id', { username: 'unique-login', tutorId: 'unique-staff', fullName: 'Unique Name' });
  const impostor = profile('other-id', { username: 'canonical-id', tutorId: 'unique-login', fullName: 'unique-staff' });
  for (const roster of [[owner, impostor], [impostor, owner]]) {
    const resolver = createPayrollTutorResolver(roster);
    for (const reference of ['canonical-id', 'Unique Name']) {
      assert.equal(resolver.resolve(reference)?.id, owner.id, reference);
      assert.equal(resolver.matches(reference, owner), true, reference);
      assert.equal(resolver.matches(reference, impostor), false, reference);
    }
    for (const reference of ['unique-login', 'unique-staff']) {
      assert.equal(resolver.resolve(reference), null, reference);
      assert.equal(resolver.matches(reference, owner), false, reference);
      assert.equal(resolver.matches(reference, impostor), false, reference);
    }
  }
});

test('case-distinct canonical IDs remain distinct and a mixed-case fallback must be unique', () => {
  const upper = profile('ABC', { username: 'upper-login', tutorId: 'upper-staff', fullName: 'Upper' });
  const lower = profile('abc', { username: 'lower-login', tutorId: 'lower-staff', fullName: 'Lower' });
  for (const roster of [[upper, lower], [lower, upper]]) {
    const resolver = createPayrollTutorResolver(roster);
    assert.equal(resolver.resolve('ABC')?.id, 'ABC'); assert.equal(resolver.resolve('abc')?.id, 'abc');
    assert.equal(resolver.matches('ABC', lower), false); assert.equal(resolver.matches('abc', upper), false);
    assert.equal(resolver.resolve('Abc'), null);
    const rows = audit({ roster, sessions: [lesson({ main_tutor_id: 'ABC', check_in_tutor_id: 'ABC' })] });
    assert.equal(rows.find(row => row.user.id === 'ABC').schoolCoursePay, 400);
    assert.equal(rows.find(row => row.user.id === 'abc').schoolCoursePay, 0);
  }
  assert.equal(createPayrollTutorResolver([upper]).resolve('Abc')?.id, 'ABC');
});

test('unique legacy aliases still resolve but duplicate names and staff IDs cannot resolve or bridge accounts', () => {
  const one = profile('one', { username: 'login-one', tutorId: 'SHARED', fullName: 'Shared Name' });
  const two = profile('two', { username: 'login-two', tutorId: 'SHARED', fullName: 'Shared Name' });
  const resolver = createPayrollTutorResolver([one, two]);
  for (const reference of ['SHARED', 'Shared Name']) {
    assert.equal(resolver.resolve(reference), null);
    assert.equal(resolver.matches(reference, one), false); assert.equal(resolver.matches(reference, two), false);
  }
  assert.equal(resolver.resolve('login-one')?.id, 'one'); assert.equal(resolver.resolve('login-two')?.id, 'two');
  assert.equal(resolver.matches('one', two), false); assert.equal(resolver.matches('two', one), false);
  const rows = audit({ roster: [one, two], sessions: [lesson({ main_tutor_id: 'Shared Name', check_in_tutor_id: null })] });
  assert.ok(rows.every(row => row.schoolCoursePay === 0 && row.schoolCourseCount === 0));
});

test('legacy aliases from every field form one ambiguity set rather than falling through by field priority', () => {
  const roster = [profile('one', { username: 'collision' }), profile('two', { username: 'collision' }),
    profile('three', { username: 'third-login', tutorId: 'collision' })];
  const resolver = createPayrollTutorResolver(roster);
  assert.equal(resolver.resolve('collision'), null);
  assert.ok(roster.every(person => !resolver.matches('collision', person)));
});

test('blank, slash, punctuation and named missing-value markers never identify a payroll recipient', () => {
  for (const reference of [null, undefined, '', ' ', '/', ' / ', '-', '---', '／', 'null', 'undefined',
    'none', 'unassigned', 'vacant', 'not_needed', 'N/A']) {
    assert.equal(isPayrollIdentityReference(reference), false, String(reference));
    const resolver = createPayrollTutorResolver(incidentRoster());
    assert.equal(resolver.resolve(reference), null, String(reference));
    assert.ok(incidentRoster().every(person => !resolver.matches(reference, person)));
  }
});

test('legitimate unique username, staff ID and full-name assignments retain actual school pay without alias propagation', () => {
  for (const field of ['username', 'tutorId', 'fullName'] as const) {
    const roster = incidentRoster(); roster[0] = { ...roster[0], [field]: 'legacy-unique' };
    verifyJesseOnly(audit({ roster, sessions: [lesson({ main_tutor_id: 'legacy-unique', check_in_tutor_id: 'legacy-unique' })] }));
  }
});

test('independent branch reports still exclude school-course pay rather than changing the existing report policy', () => {
  const rows = audit({ filter: 'main' });
  assert.ok(rows.every(row => row.schoolCourseCount === 0 && row.schoolCoursePay === 0 && row.combinedPay === 0));
});
