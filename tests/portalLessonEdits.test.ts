import test from 'node:test';
import assert from 'node:assert/strict';
import { firstCheckIn, lessonLeaveEdit } from '../lib/portalLessonEdits';

test('leave changes only the requested slot and preserves legacy mirrors', () => {
  const slots = [{ tutor_id:'a' }, { tutor_id:'b' }];
  const s = { assistant_tutors: slots, assistant_tutor_id:'a' };
  assert.deepEqual(lessonLeaveEdit(s,true,0), {main_tutor_status:'leave_requested'});
  assert.deepEqual(lessonLeaveEdit(s,false,1), {assistant_tutors:[slots[0], {tutor_id:'b',status:'leave_requested'}]});
  assert.deepEqual(lessonLeaveEdit({...s,assistant_tutors:'[]'},false,0), {assistant_tutor_status:'leave_requested'});
  assert.throws(() => lessonLeaveEdit(s,false,2));
});

test('editing progress preserves even partial original sign-in evidence', () => {
  for (const s of [{is_checked_in:true},{check_in_time:'old'},{check_in_tutor_id:'a'},{check_in_tutor_name:'A'}]) {
    assert.deepEqual(firstCheckIn(s,'b','B','new'), {});
  }
  assert.equal(firstCheckIn({},'b','B','new').check_in_tutor_id,'b');
});
