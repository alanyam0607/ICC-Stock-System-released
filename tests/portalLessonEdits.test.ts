import test from 'node:test';
import assert from 'node:assert/strict';
import { firstCheckIn, lessonClaimEdit, lessonLeaveEdit } from '../lib/portalLessonEdits';

test('leave changes only the requested slot and preserves legacy mirrors', () => {
  const slots = [{ tutor_id:'a' }, { tutor_id:'b' }];
  const s = { assistant_tutors: slots, assistant_tutor_id:'a' };
  assert.deepEqual(lessonLeaveEdit(s,true,0), {main_tutor_status:'leave_requested'});
  assert.deepEqual(lessonLeaveEdit(s,false,1), {assistant_tutors:[slots[0], {tutor_id:'b',status:'leave_requested'}]});
  assert.deepEqual(lessonLeaveEdit({...s,assistant_tutor_id:'none'},false,0), {
    assistant_tutors:[{tutor_id:'a',status:'leave_requested'}, slots[1]],
    assistant_tutor_status:'leave_requested',
  });
  assert.deepEqual(lessonLeaveEdit({...s,assistant_tutors:'[]'},false,0), {assistant_tutor_status:'leave_requested'});
  assert.throws(() => lessonLeaveEdit(s,false,2));
});

test('claim sends minimal slot diff without pay fields and recomputes public pool state', () => {
  const mainVacant = {
    main_tutor_id: null,
    main_tutor_status: 'vacant',
    main_tutor_rate: 150,
    assistant_tutors: [{ id: 'a1', tutor_id: 't2', status: 'assigned', rate: 80 }],
  };
  assert.deepEqual(lessonClaimEdit(mainVacant, true, 0, 't1'), {
    main_tutor_id: 't1',
    main_tutor_status: 'assigned',
    is_public_pool: false,
  });

  const twoAsst = {
    main_tutor_id: 'm1',
    main_tutor_status: 'assigned',
    assistant_tutors: [
      { id: 'a1', tutor_id: null, status: 'vacant', rate: 80 },
      { id: 'a2', tutor_id: null, status: 'vacant', rate: 80 },
    ],
  };
  assert.deepEqual(lessonClaimEdit(twoAsst, false, 0, 't1'), {
    assistant_tutors: [
      { id: 'a1', tutor_id: 't1', status: 'assigned', rate: 80 },
      { id: 'a2', tutor_id: null, status: 'vacant', rate: 80 },
    ],
    assistant_tutor_id: 't1',
    assistant_tutor_status: 'assigned',
    is_public_pool: true,
  });

  const legacyVacant = {
    main_tutor_id: 'm1',
    main_tutor_status: 'assigned',
    assistant_tutors: [],
    assistant_tutor_id: null,
    assistant_tutor_status: 'vacant',
  };
  assert.deepEqual(lessonClaimEdit(legacyVacant, false, 0, 't1'), {
    assistant_tutor_id: 't1',
    assistant_tutor_status: 'assigned',
    is_public_pool: false,
  });
});

test('editing progress preserves even partial original sign-in evidence', () => {
  for (const s of [{is_checked_in:true},{check_in_time:'old'},{check_in_tutor_id:'a'},{check_in_tutor_name:'A'}]) {
    assert.deepEqual(firstCheckIn(s,'b','B','new'), {});
  }
  assert.equal(firstCheckIn({},'b','B','new').check_in_tutor_id,'b');
});
