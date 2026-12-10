/** Session overrides are authoritative. Do not restore an obsolete legacy assistant or historical submitter. */
export function sessionAssignments(row: Record<string, any>): { userId: string; role: 'main' | 'assistant'; status: 'assigned' | 'leave_requested' }[] {
  const active = (value: unknown) => value == null || value === '' || value === 'assigned' || value === 'leave_requested';
  const result: { userId: string; role: 'main' | 'assistant'; status: 'assigned' | 'leave_requested' }[] = [];
  const add = (userId: unknown, role: 'main' | 'assistant', status: unknown) => {
    if (typeof userId === 'string' && userId && active(status)) result.push({ userId, role, status: status === 'leave_requested' ? status : 'assigned' });
  };
  add(row.main_tutor_id, 'main', row.main_tutor_status);
  let assistants = row.assistant_tutors;
  if (typeof assistants === 'string') { try { assistants = JSON.parse(assistants); } catch { return result; } }
  if (Array.isArray(assistants) && assistants.length) {
    for (const assistant of assistants) if (assistant && typeof assistant === 'object') add(assistant.tutor_id, 'assistant', assistant.status);
  } else if (assistants == null || Array.isArray(assistants)) add(row.assistant_tutor_id, 'assistant', row.assistant_tutor_status);
  return result;
}
