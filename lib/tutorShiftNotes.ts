type WorkType = 'teaching' | 'misc';
const headings: [string, WorkType[]][] = [
  ['工作意向：教學及雜務', ['teaching', 'misc']],
  ['工作意向：教學', ['teaching']],
  ['工作意向：雜務', ['misc']],
];

/** Same human-readable prefix as the native portal; preserve all user note bytes. */
export function encodeShiftTutorNote(note: string | null | undefined, types: WorkType[]): string {
  const teaching = types.includes('teaching'), misc = types.includes('misc');
  if (!teaching && !misc) return note || '';
  const heading = teaching && misc ? headings[0][0] : teaching ? headings[1][0] : headings[2][0];
  return note ? `${heading}\n\n${note}` : heading;
}

export function decodeShiftTutorNote(value: unknown): { note: string; workTypes?: WorkType[] } {
  const note = typeof value === 'string' ? value : '';
  const newline = note.indexOf('\n');
  const first = (newline < 0 ? note : note.slice(0, newline)).replace(/\r$/, '');
  const found = headings.find(([heading]) => heading === first);
  if (!found) return { note };
  let rest = newline < 0 ? '' : note.slice(newline + 1);
  if (rest.startsWith('\r\n')) rest = rest.slice(2);
  else if (rest.startsWith('\n')) rest = rest.slice(1);
  return { note: rest, workTypes: [...found[1]] };
}

type ApprovedWorkType = WorkType | 'both';
const ADMIN_META = '\n[ICC_SHIFT_ADMIN_META_V1]';
type ShiftAdminMetadata = { approvedWorkType?: ApprovedWorkType; reviewedBy?: string; reviewedAt?: string };
const isApprovedType = (value: unknown): value is ApprovedWorkType => value === 'teaching' || value === 'misc' || value === 'both';

/** These fields do not exist in the deployed table. Keep them losslessly in admin_note. */
export function encodeAdminNoteWithWorkType(note?: string | null, workType?: ApprovedWorkType, review: { reviewedBy?: string; reviewedAt?: string } = {}): string {
  const metadata: ShiftAdminMetadata = { ...review };
  if (isApprovedType(workType)) metadata.approvedWorkType = workType;
  // Keep the existing tag readable by already-open/older portal clients.
  const legacyPrefix = isApprovedType(workType) ? `[APPROVED_WORK_TYPE:${workType}] ` : '';
  return `${legacyPrefix}${note ?? ''}${ADMIN_META}${JSON.stringify(metadata)}`;
}

export function decodeAdminNoteAndWorkType(rawNote?: string | null, rawApprovedWorkType?: string | null): ShiftAdminMetadata & { adminNote: string } {
  const note = rawNote ?? '';
  const index = note.lastIndexOf(ADMIN_META);
  if (index >= 0) {
    try {
      const metadata = JSON.parse(note.slice(index + ADMIN_META.length));
      if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
        const storedNote = note.slice(0, index);
        const prefix = isApprovedType(metadata.approvedWorkType) ? `[APPROVED_WORK_TYPE:${metadata.approvedWorkType}] ` : '';
        return {
          adminNote: prefix && storedNote.startsWith(prefix) ? storedNote.slice(prefix.length) : storedNote,
          approvedWorkType: isApprovedType(rawApprovedWorkType) ? rawApprovedWorkType : isApprovedType(metadata.approvedWorkType) ? metadata.approvedWorkType : undefined,
          reviewedBy: typeof metadata.reviewedBy === 'string' ? metadata.reviewedBy : undefined,
          reviewedAt: typeof metadata.reviewedAt === 'string' ? metadata.reviewedAt : undefined,
        };
      }
    } catch { /* A malformed legacy marker remains visible rather than discarding a note. */ }
  }
  // Older portal versions already stored this tag in admin_note.
  const match = note.match(/\[APPROVED_WORK_TYPE:(teaching|misc|both)\]/);
  return {
    approvedWorkType: isApprovedType(rawApprovedWorkType) ? rawApprovedWorkType : match?.[1] as ApprovedWorkType | undefined,
    adminNote: match ? note.replace(/\[APPROVED_WORK_TYPE:(teaching|misc|both)\]/g, '').trim() : note,
  };
}
