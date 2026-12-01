/** Null/false/zero returned by the server are intentional values, not cache misses. */
export function storedClaimField(row: Record<string, any>, key: string, alias: string, fallback?: any): any {
  if (row[key] !== undefined) return row[key];
  if (row[alias] !== undefined) return row[alias];
  return fallback;
}

export function isPhysicalClaim(row: Record<string, any>, cached?: { isPhysical?: boolean; receiptType?: string }): boolean {
  const flag = storedClaimField(row, 'is_physical', 'isPhysical');
  if (flag !== undefined && flag !== null) return flag === true || flag === 'true' || flag === 1 || flag === '1';
  const type = storedClaimField(row, 'receipt_type', 'receiptType');
  if (type) return String(type).trim().toLowerCase() === 'physical';
  // Legacy records without either field can still use the original annotation.
  if ([row.notes, row.title].some(text => typeof text === 'string' && /實體單|實體紙本/.test(text))) return true;
  return cached?.isPhysical === true || cached?.receiptType === 'physical';
}

// These fields are not present in the existing database. Persist them in its notes TEXT column.
const METADATA_MARKER = '\n[ICC_CLAIM_META_V1]';
const metadataFields = {
  claim_number: 'claimNumber', is_physical: 'isPhysical', receipt_type: 'receiptType',
  physical_receipt_received: 'physicalReceiptReceived',
  physical_receipt_received_at: 'physicalReceiptReceivedAt',
  physical_receipt_received_by: 'physicalReceiptReceivedBy'
} as const;

export function decodeClaimNotes(value: unknown): { notes: string | null; metadata: Record<string, unknown> } {
  if (typeof value !== 'string') return { notes: null, metadata: {} };
  const index = value.lastIndexOf(METADATA_MARKER);
  if (index < 0) return { notes: value, metadata: {} };
  try {
    const parsed = JSON.parse(value.slice(index + METADATA_MARKER.length));
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('Invalid metadata');
    const metadata = Object.fromEntries(Object.keys(metadataFields)
      .filter(key => parsed[key] === null || typeof parsed[key] === 'string' || typeof parsed[key] === 'boolean')
      .map(key => [key, parsed[key]]));
    return { notes: value.slice(0, index) || null, metadata };
  } catch {
    return { notes: value, metadata: {} };
  }
}

/** Explicit compatibility codec, not an error-driven drop of business fields. */
export function toDatabaseClaimPayload(payload: Record<string, unknown>, baseline: Record<string, any> = {}): Record<string, any> {
  const output = { ...payload };
  const metadata: Record<string, unknown> = { ...decodeClaimNotes(baseline.notes).metadata };
  for (const [column, field] of Object.entries(metadataFields)) {
    if (baseline[field] !== undefined) metadata[column] = baseline[field];
    if (Object.hasOwn(payload, column)) metadata[column] = payload[column] ?? null;
    delete output[column];
  }
  const notes = decodeClaimNotes(Object.hasOwn(payload, 'notes') ? payload.notes : baseline.notes).notes;
  output.notes = Object.keys(metadata).length ? `${notes || ''}${METADATA_MARKER}${JSON.stringify(metadata)}` : notes;
  return output;
}
