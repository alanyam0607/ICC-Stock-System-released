/** Writes succeed only after a server representation or an exact, scoped read-back. */
export type WriteOutcome = 'confirmed' | 'rejected' | 'unknown';
export interface ConfirmedWriteResult {
  success: boolean;
  data: any;
  error: any;
  queued?: false;
  writeOutcome: WriteOutcome;
  requiresReview: boolean;
}
export interface WriteOptions {
  table: string;
  type: 'insert' | 'update' | 'upsert' | 'delete';
  payload?: any;
  matchField?: string;
  matchValue?: any;
  /** Only an insert into applications, whose id is its unique key, can use this. */
  retryAbsentApplication?: boolean;
}

const timestampFields = new Set(['createdAt', 'shippedAt', 'created_at', 'shipped_at',
  'updated_at', 'reviewed_at', 'timestamp', 'original_timestamp', 'verified_at']);
const timeFields = new Set(['delivery_time', 'start_time', 'end_time', 'available_start_time', 'available_end_time',
  'approved_start_time', 'approved_end_time']);
const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
const cloneJSON = (value: any) => JSON.parse(JSON.stringify(value));
const sameValue = (a: any, b: any): boolean => {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
  }
  return false;
};

/** Compare only supplied columns; never coerce quantities, nulls, strings, or nested JSON. */
export function writePayloadMatches(actual: any, expected: Record<string, any>): boolean {
  if (!actual || typeof actual !== 'object') return false;
  return Object.entries(expected).every(([key, value]) => {
    if (timeFields.has(key) && typeof value === 'string' && typeof actual[key] === 'string') {
      const normalize = (time: string) => /^\d{2}:\d{2}$/.test(time) ? `${time}:00` : time;
      return normalize(actual[key]) === normalize(value);
    }
    if (timestampFields.has(key) && typeof value === 'string' && typeof actual[key] === 'string'
      && /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) && /(?:Z|[+-]\d{2}:?\d{2})$/.test(actual[key])) {
      const a = Date.parse(value), b = Date.parse(actual[key]);
      return Number.isFinite(a) && a === b;
    }
    return Object.hasOwn(actual, key) && sameValue(actual[key], value);
  });
}

const confirmed = (data: any): ConfirmedWriteResult => ({ success: true, data, error: null, queued: false, writeOutcome: 'confirmed', requiresReview: false });
function failure(code: string, message: string, outcome: WriteOutcome, cause?: any): ConfirmedWriteResult {
  const error = { code, message, writeOutcome: outcome, requiresReview: outcome === 'unknown',
    ...(typeof cause?.code === 'string' ? { causeCode: cause.code } : {}) };
  return { success: false, data: null, error, queued: false, writeOutcome: outcome, requiresReview: outcome === 'unknown' };
}

/** SQL statement rejection is not a network retry signal. Connection-class errors remain ambiguous. */
export function isDefiniteWriteRejection(error: any): boolean {
  const code = String(error?.code || '');
  if (/^(?:[0-9]{2}|F0|HV|P0|XX)[0-9A-Z]{3}$/.test(code) && !code.startsWith('08')) return true;
  if (/^PGRST\d+$/.test(code)) return true;
  return [400, 401, 403, 404, 405, 409, 413, 422, 429].includes(Number(error?.status));
}

/** Keep old schema compatibility only where removing a field loses no submitted meaning. */
function compatiblePayload(table: string, rows: any[], error: any): any[] | null {
  if (!['PGRST204', '42703'].includes(String(error?.code || ''))) return null;
  const match = String(error?.message || '').match(/Could not find the '([^']+)' column|column "([^"]+)" of relation/);
  const column = match?.[1] || match?.[2];
  if (!column || !rows.some(row => Object.hasOwn(row, column))) return null;
  const twin = column === 'reference_id' ? 'referenceId' : column === 'referenceId' ? 'reference_id' : null;
  const losslessAlias = table === 'applications' && twin && rows.every(row => !Object.hasOwn(row, column)
    || (Object.hasOwn(row, twin) && sameValue(row[column], row[twin])));
  // Older tutor_shifts has no approved_work_type. A new pending row's null is only a placeholder.
  const unusedDefault = table === 'tutor_shifts' && column === 'approved_work_type'
    && rows.every(row => row.status === 'pending' && row[column] == null);
  if (!losslessAlias && !unusedDefault) return null;
  return rows.map(row => { const copy = { ...row }; delete copy[column]; return copy; });
}

function rowsConfirm(data: any, rows: any[], type: WriteOptions['type']): boolean {
  if (!Array.isArray(data) || !data.length || data.some(row => !row || row.id == null)) return false;
  if (type === 'delete') return data.every(row => row && row.id != null);
  if (type === 'update') return data.every(row => writePayloadMatches(row, rows[0]));
  if (data.length !== rows.length) return false;
  const unmatched = [...data];
  return rows.every(expected => {
    const index = unmatched.findIndex(actual => writePayloadMatches(actual, expected));
    if (index < 0) return false;
    unmatched.splice(index, 1);
    return true;
  });
}

export async function performConfirmedWrite(client: any, options: WriteOptions): Promise<ConfirmedWriteResult> {
  const { table, type, matchField = 'id', matchValue } = options;
  let rows: any[];
  try {
    rows = type === 'delete' ? [] : cloneJSON(Array.isArray(options.payload) ? options.payload : [options.payload]);
  } catch { return failure('WRITE_INVALID_PAYLOAD', '資料格式不完整，未有提交。', 'rejected'); }
  if (!identifier.test(table) || !identifier.test(matchField)
    || (type !== 'delete' && (!rows.length || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row)
      || !Object.keys(row).length || Object.keys(row).some(key => !identifier.test(key)))))
    || ((type === 'update' || type === 'delete') && (matchValue === undefined || matchValue === null || matchValue === ''))
    || (type === 'update' && rows.length !== 1)) {
    return failure('WRITE_INVALID_PAYLOAD', '資料或原單號不完整，未有提交。', 'rejected');
  }
  const ids = rows.map(row => row.id);
  const stableIds = ids.length > 0 && ids.every(id => typeof id === 'string' && id.length > 0)
    && new Set(ids).size === ids.length;
  if (options.retryAbsentApplication && !stableIds) return failure('WRITE_STABLE_ID_REQUIRED', '申請缺少固定單號，未有提交。', 'rejected');
  // An update by a non-unique filter cannot be confirmed from a bounded subset of matching rows.
  const canReadBack = (type === 'update' && matchField === 'id') || type === 'delete'
    || ((type === 'insert' || type === 'upsert') && stableIds);
  let retriedAbsent = false;
  let schemaFallbacks = 0;

  while (true) {
    let result: any;
    try {
      let query = client.from(table);
      if (type === 'insert' || type === 'upsert') query = query[type](rows);
      else if (type === 'update') query = query.update(rows[0]).eq(matchField, matchValue);
      else query = query.delete().eq(matchField, matchValue);
      // Returning rows distinguishes a successful write from a zero-row update or RLS-filtered result.
      result = await query.select(type === 'delete' ? 'id' : '*');
    } catch (error) { result = { error }; }

    if (!result?.error && rowsConfirm(result?.data, rows, type)) return confirmed(result.data);
    if (!result?.error && (type === 'update' || type === 'delete') && Array.isArray(result?.data) && !result.data.length) {
      return failure('WRITE_NO_ROWS', '伺服器沒有確認任何資料變更；請重新讀取原紀錄核對。', 'rejected');
    }
    const error = result?.error && typeof result.error === 'object'
      ? { ...result.error, status: result.error.status ?? result.status } : result?.error;
    const fallback = error && schemaFallbacks < 2 ? compatiblePayload(table, rows, error) : null;
    if (fallback) { rows = fallback; schemaFallbacks++; continue; }
    const duplicate = String(error?.code || '') === '23505';
    if (error && !retriedAbsent && isDefiniteWriteRejection(error) && !(duplicate && type === 'insert' && stableIds)) {
      return failure(String(error.code || 'WRITE_REJECTED'), '伺服器拒絕寫入，資料未獲確認。請檢查資料或權限後再提交。', 'rejected', error);
    }
    if (!canReadBack) return failure('WRITE_OUTCOME_UNKNOWN', '未收到伺服器確認，亦沒有固定單號可核對。請先重新讀取紀錄確認，勿重複提交；資料沒有加入離線重送。', 'unknown', error);

    let read: any;
    try {
      const columns = type === 'delete' ? 'id' : [...new Set(['id', ...rows.flatMap(row => Object.keys(row))])].join(',');
      let query = client.from(table).select(columns);
      query = type === 'update' || type === 'delete' ? query.eq(matchField, matchValue) : query.in('id', ids);
      read = await query.limit(type === 'update' || type === 'delete' ? 2 : ids.length + 1);
    } catch (readError) { read = { error: readError }; }
    if (read?.error || !Array.isArray(read?.data)) {
      return failure('WRITE_VERIFICATION_FAILED', '寫入結果未明，讀回核對亦失敗。請保留原單號，待連線恢復後核對，勿建立另一張單。', 'unknown', read?.error);
    }
    if (type === 'update' && read.data.some((row: any) => row?.[matchField] !== matchValue)) {
      return failure('WRITE_CONFLICT_REVIEW', '讀回的紀錄與原單號不一致，未當作成功。', 'unknown', error);
    }
    if (type === 'delete' && read.data.length === 0) return confirmed([]);
    if (type !== 'delete' && rowsConfirm(read.data, rows, type)) return confirmed(read.data);
    if (read.data.length === 0 && !duplicate && options.retryAbsentApplication && table === 'applications'
      && type === 'insert' && rows.length === 1 && stableIds && !retriedAbsent) {
      // Only this known unique key makes an overlap with a delayed first insert safe: one may win, never two rows.
      retriedAbsent = true;
      continue;
    }
    return failure(read.data.length ? 'WRITE_CONFLICT_REVIEW' : 'WRITE_NOT_CONFIRMED',
      read.data.length ? '原單號的伺服器資料與本次提交不同，未當作成功；請核對，系統不會覆寫或重送。'
        : '仍未確認寫入結果。請保留原單號並重新讀取核對；系統不會繼續重送。', 'unknown', error);
  }
}

/** Notify demand-loaded views of successful REST mutations without consuming or changing the response. */
export function createWriteNotifyingFetch(projectUrl: string, fetcher: typeof fetch, notify: (table: string) => void): typeof fetch {
  const origin = new URL(projectUrl).origin;
  return async (input, init) => {
    const response = await fetcher(input, init);
    const method = String(init?.method || (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (response.ok && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      try {
        const url = new URL(typeof input === 'string' || input instanceof URL ? input.toString() : input.url);
        const match = url.pathname.match(/^\/rest\/v1\/([A-Za-z_][A-Za-z0-9_]*)$/);
        if (url.origin === origin && match) notify(match[1]);
      } catch { /* A notification must never convert a successful HTTP response into a failed write. */ }
    }
    return response;
  };
}
