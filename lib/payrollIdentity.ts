interface PayrollTutorIdentity {
  id?: unknown;
  username?: unknown;
  tutorId?: unknown;
  fullName?: unknown;
}

const placeholders = new Set(['null', 'undefined', 'unassigned', 'vacant', 'not_needed', 'none', 'n/a', 'na', 'unset']);

function identityKey(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const key = String(value).trim().toLowerCase();
  // A slash/dash is a missing-value marker, never evidence of a shared identity.
  return placeholders.has(key) || !/[\p{L}\p{N}]/u.test(key) ? '' : key;
}

export const isPayrollIdentityReference = (value: unknown): boolean => identityKey(value) !== '';

function canonicalId(value: unknown): string {
  return identityKey(value) ? String(value).trim() : '';
}

/** Resolve a stored assignment to ONE account before comparing payroll recipients.
 * Exact canonical IDs win. Legacy aliases must identify a unique account across
 * all fields; they never join two different account IDs together.
 */
export function createPayrollTutorResolver<T extends PayrollTutorIdentity>(roster: readonly T[]) {
  const exactIds = new Map<string, T>();
  const foldedIds = new Map<string, T | null>();
  const aliases = new Map<string, T | null>();
  const addUnique = (index: Map<string, T | null>, key: string, profile: T) => {
    if (!key) return;
    if (!index.has(key)) index.set(key, profile);
    else if (canonicalId(index.get(key)?.id) !== canonicalId(profile.id)) index.set(key, null);
  };
  for (const profile of roster) {
    const id = canonicalId(profile.id);
    if (!id) continue;
    exactIds.set(id, profile);
    addUnique(foldedIds, identityKey(id), profile);
    for (const field of ['username', 'tutorId', 'fullName'] as const) {
      addUnique(aliases, identityKey(profile[field]), profile);
    }
  }

  const resolve = (reference: unknown): T | null => {
    const key = identityKey(reference);
    if (!key) return null;
    const exact = exactIds.get(canonicalId(reference));
    if (exact) return exact;
    if (foldedIds.has(key)) return foldedIds.get(key) ?? null;
    return aliases.get(key) ?? null;
  };

  return {
    resolve,
    matches(reference: unknown, tutor: PayrollTutorIdentity): boolean {
      const resolved = resolve(reference);
      return !!resolved && canonicalId(resolved.id) === canonicalId(tutor.id);
    },
  };
}
