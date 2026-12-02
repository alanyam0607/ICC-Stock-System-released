import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { transformSync } from 'esbuild';
import { AgentApiError } from '../lib/agentTypes';
import {
  assignmentTutorIds,
  courseAssignmentPaySchema,
  courseAssignmentsSchema,
  inheritCourseAssignments,
  planCourseAssignments,
  projectCourseAssignments,
} from '../lib/agentCourseAssignments';

const options = { target: 'session' as const, seed: 'session-1' };
const original = () => ({
  main_tutor_id: 'main-1',
  main_tutor_status: 'assigned',
  main_tutor_rate: 200,
  main_tutor_hour_subsidy: 0.5,
  main_tutor_rate_subsidy: 30,
  main_tutor_extra_subsidy: 40,
  main_tutor_subsidy_reason: '保留備註',
  main_tutor_rate_tiers: [{ hours: 1.5, rate: 180, label: '教學' }],
  assistant_tutors: [
    {
      id: 'slot-1',
      tutor_id: 'assistant-1',
      status: 'leave_requested',
      rate: 120,
      hour_subsidy: 0.25,
      rate_subsidy: 10,
      extra_subsidy: 15,
      subsidy_reason: '助教備註',
      rate_tiers: [{ hours: 1, rate: 110 }],
      use_tiered_rate: true,
    },
  ],
  assistant_tutor_id: 'stale-legacy',
  assistant_tutor_rate: 999,
  assistant_tutor_status: 'assigned',
  is_public_pool: false,
  progress_note: 'keep',
  progress_photos: ['photo'],
  is_checked_in: true,
});
const invalid = (run: () => unknown) =>
  assert.throws(run, (error: unknown) => error instanceof AgentApiError && error.status === 400);

test('new template defaults use real columns only; no assignment means no phantom assistant', () => {
  const patch = planCourseAssignments(null, undefined, { ...options, target: 'course' });
  assert.equal(patch.main_tutor_id, null);
  assert.equal(patch.main_tutor_rate, 0);
  assert.equal(patch.main_tutor_rate_tiers, null);
  assert.deepEqual(patch.assistant_tutors, []);
  for (const key of ['main_tutor_status', 'assistant_tutor_status', 'is_public_pool'])
    assert.equal(Object.hasOwn(patch, key), false);
  assert.deepEqual(projectCourseAssignments(patch).assistants, []);
  const inherited = inheritCourseAssignments(patch, 'new-lesson');
  assert.equal(inherited.main_tutor_status, 'vacant');
  assert.equal(inherited.assistant_tutor_status, 'not_needed');
  assert.equal(inherited.is_public_pool, true);
  assert.deepEqual(inherited.assistant_tutors, []);
});

test('replacing a tutor requires explicit rate and never copies former occupant subsidies, reason or tiers', () => {
  const before = original();
  invalid(() => planCourseAssignments(before, { main: { tutorId: 'replacement' } }, options));
  invalid(() =>
    planCourseAssignments(before, { main: { tutorId: 'replacement', pay: { extraSubsidy: 0 } } }, options),
  );
  const patch = planCourseAssignments(before, { main: { tutorId: 'replacement', pay: { rate: 0 } } }, options);
  assert.equal(patch.main_tutor_rate, 0);
  assert.equal(patch.main_tutor_hour_subsidy, 0);
  assert.equal(patch.main_tutor_rate_subsidy, 0);
  assert.equal(patch.main_tutor_extra_subsidy, 0);
  assert.equal(patch.main_tutor_subsidy_reason, '');
  assert.equal(patch.main_tutor_rate_tiers, null);
  assert.equal(Object.hasOwn(patch, 'assistant_tutors'), false);
  assert.equal(Object.hasOwn(patch, 'progress_note'), false);
  assert.equal(Object.hasOwn(patch, 'is_checked_in'), false);
});

test('unchanged main preserves omitted pay including tiers and permits explicit zero-only adjustment', () => {
  const before = original(),
    snapshot = structuredClone(before);
  const patch = planCourseAssignments(before, { main: { tutorId: 'main-1', pay: { extraSubsidy: 0 } } }, options);
  assert.equal(patch.main_tutor_extra_subsidy, 0);
  assert.equal(Object.hasOwn(patch, 'main_tutor_rate'), false);
  assert.equal(Object.hasOwn(patch, 'main_tutor_rate_tiers'), false);
  assert.deepEqual(before, snapshot);
  assert.deepEqual(planCourseAssignments(before, undefined, options), {});
});

test('same assistant slot/person preserves pay and pending leave, repairing stale legacy mirrors', () => {
  const before = original(),
    snapshot = structuredClone(before);
  const patch = planCourseAssignments(before, { assistants: [{ id: 'slot-1', tutorId: 'assistant-1' }] }, options);
  assert.deepEqual(patch.assistant_tutors, before.assistant_tutors);
  assert.equal(patch.assistant_tutor_id, 'assistant-1');
  assert.equal(patch.assistant_tutor_rate, 120);
  assert.equal(patch.assistant_tutor_status, 'leave_requested');
  assert.equal(patch.is_public_pool, false);
  patch.assistant_tutors[0].rate_tiers[0].rate = 1;
  assert.deepEqual(before, snapshot, 'nested draft is independent');
});

test('assistant replacement and main/assistant swaps require explicit pay in each new role', () => {
  const before = original();
  invalid(() => planCourseAssignments(before, { assistants: [{ id: 'slot-1', tutorId: 'new-user' }] }, options));
  invalid(() =>
    planCourseAssignments(
      before,
      { main: { tutorId: 'assistant-1', pay: { rate: 180 } }, assistants: [{ id: 'slot-1', tutorId: 'main-1' }] },
      options,
    ),
  );
  const patch = planCourseAssignments(
    before,
    {
      main: { tutorId: 'assistant-1', pay: { rate: 180 } },
      assistants: [{ id: 'slot-1', tutorId: 'main-1', pay: { rate: 90 } }],
    },
    options,
  );
  assert.equal(patch.main_tutor_rate, 180);
  assert.equal(patch.assistant_tutor_rate, 90);
  assert.equal(patch.assistant_tutor_extra_subsidy, 0);
  assert.equal(patch.assistant_tutor_rate_tiers, null);
});

test('reordering slots carries only the same exact slot/person pay; aliases and missing old slot IDs cannot steal pay', () => {
  const before = original();
  before.assistant_tutors.push({
    ...before.assistant_tutors[0],
    id: 'slot-2',
    tutor_id: 'assistant-2',
    rate: 140,
  });
  const patch = planCourseAssignments(
    before,
    {
      assistants: [
        { id: 'slot-2', tutorId: 'assistant-2' },
        { id: 'slot-1', tutorId: 'assistant-1' },
      ],
    },
    options,
  );
  assert.equal(patch.assistant_tutor_rate, 140);
  assert.equal(patch.assistant_tutors[1].rate, 120);
  invalid(() => planCourseAssignments(before, { assistants: [{ tutorId: 'assistant-1' }] }, options));
  invalid(() =>
    planCourseAssignments(
      before,
      { assistants: [{ id: 'foreign-slot', tutorId: 'assistant-1', pay: { rate: 5 } }] },
      options,
    ),
  );
  invalid(() =>
    planCourseAssignments(before, { assistants: [{ id: 'slot-1', tutorId: 'ASSISTANT-1' }] }, options),
  );
});

test('stale tutor ID on a vacant slot is a new assignment, not permission to reuse former pay', () => {
  const before: any = original();
  before.main_tutor_status = 'vacant';
  before.assistant_tutors[0].status = 'vacant';
  invalid(() => planCourseAssignments(before, { main: { tutorId: 'main-1' } }, options));
  invalid(() =>
    planCourseAssignments(before, { assistants: [{ id: 'slot-1', tutorId: 'assistant-1' }] }, options),
  );
});

test('removal clears primary and tier mirrors; vacancy and not-needed have distinct public pool effects', () => {
  const before = original();
  const removed = planCourseAssignments(before, { assistants: [] }, options);
  assert.deepEqual(removed.assistant_tutors, []);
  assert.equal(removed.assistant_tutor_id, null);
  assert.equal(removed.assistant_tutor_rate, 0);
  assert.equal(removed.assistant_tutor_rate_tiers, null);
  assert.equal(removed.assistant_tutor_status, 'not_needed');
  assert.equal(removed.is_public_pool, false);
  const vacant = planCourseAssignments(before, { assistants: [{ id: 'slot-1', tutorId: null }] }, options);
  assert.equal(vacant.assistant_tutor_status, 'vacant');
  assert.equal(vacant.is_public_pool, true);
  const unneeded = planCourseAssignments(
    before,
    { assistants: [{ id: 'slot-1', tutorId: null, status: 'not_needed' }] },
    options,
  );
  assert.equal(unneeded.is_public_pool, false);
  assert.equal(unneeded.assistant_tutor_rate, 0);
  const noMain = planCourseAssignments(before, { main: { tutorId: null } }, options);
  assert.equal(noMain.main_tutor_rate, 0);
  assert.equal(noMain.main_tutor_rate_tiers, null);
  assert.equal(noMain.is_public_pool, true);
});

test('new slot IDs are deterministic for one plan and independent across lessons', () => {
  const value = { assistants: [{ tutorId: 'new-user', pay: { rate: 80 } }] };
  const a = planCourseAssignments(null, value, options),
    b = planCourseAssignments(null, value, options);
  assert.deepEqual(a, b);
  assert.notEqual(
    a.assistant_tutors[0].id,
    planCourseAssignments(null, value, { ...options, seed: 'session-2' }).assistant_tutors[0].id,
  );
});

test('new lessons inherit intended template pay, do not retain template slot IDs or historical evidence', () => {
  const before = original(),
    snapshot = structuredClone(before);
  const lesson = inheritCourseAssignments(before, 'lesson-2');
  assert.equal(lesson.main_tutor_rate, 200);
  assert.deepEqual(lesson.main_tutor_rate_tiers, before.main_tutor_rate_tiers);
  assert.equal(lesson.assistant_tutor_rate, 120);
  assert.equal(lesson.assistant_tutor_status, 'assigned');
  assert.notEqual(lesson.assistant_tutors[0].id, 'slot-1');
  assert.equal(Object.hasOwn(lesson, 'progress_note'), false);
  lesson.main_tutor_rate_tiers[0].rate = 999;
  assert.deepEqual(before, snapshot);
});

test('template vacant or not-needed slots never revive stale former tutor IDs in new lessons', () => {
  const before: any = original();
  before.main_tutor_status = 'vacant';
  for (const status of ['vacant', 'not_needed']) {
    before.assistant_tutors[0].status = status;
    const inherited = inheritCourseAssignments(before, 'new-lesson');
    assert.equal(inherited.main_tutor_id, null);
    assert.equal(inherited.main_tutor_status, 'vacant');
    assert.equal(inherited.assistant_tutors[0].tutor_id, null);
    assert.equal(inherited.assistant_tutors[0].status, status);
    assert.equal(inherited.assistant_tutor_id, null);
  }
});

test('JSONB/string arrays are authoritative over legacy aliases; malformed JSON fails closed', () => {
  const before: any = original();
  before.assistant_tutors = JSON.stringify(before.assistant_tutors);
  assert.equal(projectCourseAssignments(before).assistants[0].tutorId, 'assistant-1');
  assert.equal(inheritCourseAssignments(before, 'new').assistant_tutor_id, 'assistant-1');
  before.assistant_tutors = '[broken';
  assert.throws(
    () => planCourseAssignments(before, { assistants: [] }, options),
    (error: any) => error.code === 'COURSE_ASSIGNMENTS_INVALID',
  );
});

test('legacy single assistant accepts asst_1 and keeps exact pay; template empty array has no fallback', () => {
  const before = {
    main_tutor_id: 'main',
    assistant_tutor_id: 'assistant',
    assistant_tutor_rate: 75,
    assistant_tutor_status: 'assigned',
    assistant_tutor_rate_tiers: '[{"hours":1,"rate":60}]',
  };
  const patch = planCourseAssignments(before, { assistants: [{ id: 'asst_1', tutorId: 'assistant' }] }, options);
  assert.equal(patch.assistant_tutor_rate, 75);
  assert.deepEqual(patch.assistant_tutor_rate_tiers, [{ hours: 1, rate: 60 }]);
  assert.deepEqual(
    projectCourseAssignments({ assistant_tutors: [], assistant_tutor_id: null, assistant_tutor_rate: 0 })
      .assistants,
    [],
  );
});

test('duplicate tutors or slot IDs, mismatched statuses and spoofed legacy fields are rejected', () => {
  const before = original();
  for (const value of [
    { assistants: [{ tutorId: 'main-1', pay: { rate: 1 } }] },
    {
      assistants: [
        { id: 'slot-1', tutorId: 'assistant-1' },
        { id: 'slot-1', tutorId: 'assistant-2', pay: { rate: 1 } },
      ],
    },
    { assistants: [{ tutorId: 'a', status: 'vacant', pay: { rate: 1 } }] },
    { assistants: [{ tutorId: null, status: 'assigned' }] },
    { main: { tutorId: 'a', tutor_id: 'main-1', pay: { rate: 1 } } },
    { main: { tutorId: ' a', pay: { rate: 1 } } },
    { main: { tutorId: '/', pay: { rate: 1 } } },
  ])
    invalid(() => planCourseAssignments(before, value, options));
});

test('pay validates numbers without coercion, tiers are explicitly clearable, monthly policy remains unchanged', () => {
  const before = original();
  for (const rate of ['200', -1, NaN, Infinity, null])
    invalid(() => planCourseAssignments(before, { main: { tutorId: 'main-1', pay: { rate } } }, options));
  for (const rateTiers of [
    [],
    [{ hours: -1, rate: 1 }],
    [{ hours: 1, rate: '1' }],
    [{ hours: 1, rate: 1, secret: 'no' }],
  ]) {
    invalid(() => planCourseAssignments(before, { main: { tutorId: 'main-1', pay: { rateTiers } } }, options));
  }
  const patch = planCourseAssignments(
    before,
    {
      main: { tutorId: 'main-1', pay: { rateTiers: null, subsidyReason: '已包月薪' } },
      assistants: [{ id: 'slot-1', tutorId: 'assistant-1', pay: { rateTiers: null } }],
    },
    options,
  );
  assert.equal(patch.main_tutor_rate_tiers, null);
  assert.equal(patch.assistant_tutors[0].use_tiered_rate, false);
  assert.equal(projectCourseAssignments({ ...before, ...patch }).main.pay.monthlyCover, true);
  assert.match(courseAssignmentPaySchema.description, /月薪/);
});

test('projection exposes only readable assignment and pay data, never arbitrary row or nested fields', () => {
  const before: any = original();
  before.password = 'secret';
  before.assistant_tutors[0].credentials = { password: 'secret' };
  before.assistant_tutors[0].rate_tiers[0].password = 'secret';
  const result = projectCourseAssignments(before);
  assert.equal(JSON.stringify(result).includes('secret'), false);
  assert.equal(result.main.pay.rate, 200);
  assert.equal(result.assistants[0].pay.rateTiers[0].hours, 1);
  assert.equal(result.isPublicPool, false);
  before.main_tutor_rate = { password: 'secret' };
  assert.throws(
    () => projectCourseAssignments(before),
    (error: any) => error.code === 'COURSE_ASSIGNMENTS_INVALID',
  );
  assert.deepEqual(
    assignmentTutorIds({ main: { tutorId: 'x' }, assistants: [{ tutorId: 'y' }, { tutorId: null }] }),
    ['x', 'y'],
  );
  assert.equal(courseAssignmentsSchema.additionalProperties, false);
});

test('actual Portal parser keeps empty templates empty while preserving real legacy and vacant slots', () => {
  const source = fs.readFileSync(new URL('../pages/SchoolCourses.tsx', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('SchoolCourses.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const node = tree.statements.find(
    (statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === 'getAssistantTutors',
  )!;
  const code = transformSync(
    node.getText(tree).replace(/^export /, '') + '\nglobalThis.parse = getAssistantTutors;',
    { loader: 'ts' },
  ).code;
  const context: any = {};
  vm.createContext(context);
  vm.runInContext(code, context);
  for (const assistant_tutors of [[], '[]'])
    for (const rate of [undefined, null, 0]) {
      assert.equal(
        context.parse({ assistant_tutors, assistant_tutor_id: null, assistant_tutor_rate: rate }).length,
        0,
      );
    }
  for (const legacy of [
    { assistant_tutor_id: 'real' },
    { assistant_tutor_rate: 80 },
    { assistant_tutor_status: 'vacant' },
    { assistant_tutor_extra_subsidy: 100 },
    { assistant_tutor_rate_tiers: [{ hours: 1, rate: 80 }] },
  ]) {
    assert.equal(context.parse({ assistant_tutors: [], assistant_tutor_rate: 0, ...legacy }).length, 1);
  }
  assert.equal(
    context.parse({ assistant_tutors: '[broken', assistant_tutor_rate: 0 }).length,
    1,
    'malformed historical JSON retains the legacy fallback',
  );
  assert.equal(
    context.parse({ assistant_tutors: [{ tutor_id: 'real', rate: 80 }], assistant_tutor_id: 'stale' })[0].tutor_id,
    'real',
  );
});
