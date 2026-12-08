export const LINKED_ATTENDANCE_BRANCHES = ['main', 'fortress-hill'] as const;

export type LinkedAttendanceBranchId = (typeof LINKED_ATTENDANCE_BRANCHES)[number];
export type AttendanceHistoryBranchTab = LinkedAttendanceBranchId | 'all';

export interface AttendanceSessionBranchLike {
  in: { branch_id?: string | null };
  out?: { branch_id?: string | null };
}

export function isLinkedAttendanceBranch(branchId?: string | null): branchId is LinkedAttendanceBranchId {
  return branchId === 'main' || branchId === 'fortress-hill';
}

export function normalizeAttendanceBranchId(branchId?: string | null): string {
  const normalized = (branchId || '').trim();
  return normalized || 'main';
}

export function defaultAttendanceHistoryBranchTab(
  branchId: string | undefined | null,
  isTutorViewer: boolean,
): AttendanceHistoryBranchTab {
  if (!isLinkedAttendanceBranch(branchId)) return 'all';
  if (isTutorViewer) return 'all';
  return branchId;
}

export function filterSessionsByHistoryBranchTab<T extends AttendanceSessionBranchLike>(
  sessions: readonly T[],
  branchId: string | undefined | null,
  tab: AttendanceHistoryBranchTab,
): T[] {
  if (!isLinkedAttendanceBranch(branchId) || tab === 'all') {
    return [...sessions];
  }
  return sessions.filter((session) => normalizeAttendanceBranchId(session.in.branch_id) === tab);
}

export function countLinkedBranchSessions(
  sessions: readonly AttendanceSessionBranchLike[],
): { main: number; 'fortress-hill': number; all: number } {
  let main = 0;
  let fortressHill = 0;
  for (const session of sessions) {
    const normalized = normalizeAttendanceBranchId(session.in.branch_id);
    if (normalized === 'main') main += 1;
    else if (normalized === 'fortress-hill') fortressHill += 1;
  }
  return { main, 'fortress-hill': fortressHill, all: sessions.length };
}

export function resolveManualAttendanceBranchId(
  currentBranchId: string,
  tab: AttendanceHistoryBranchTab,
): string {
  if (isLinkedAttendanceBranch(currentBranchId) && tab !== 'all') {
    return tab;
  }
  return currentBranchId;
}

export function attendanceBranchExportTag(
  currentBranchId: string,
  tab: AttendanceHistoryBranchTab,
): string {
  if (!isLinkedAttendanceBranch(currentBranchId)) return '';
  if (tab === 'main') return '_總校';
  if (tab === 'fortress-hill') return '_炮台山分校';
  return '_總校及炮台山';
}
