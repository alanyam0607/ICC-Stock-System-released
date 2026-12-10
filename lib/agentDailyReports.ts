import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { AgentApiError, requireAgentScope, type AgentPrincipal, type AgentScope } from './agentTypes';
import { stocktakeSheet } from './agentStocktakeSheet';
import { shiftRoster } from './agentShiftRoster';

type Query = Record<string, unknown>;
type Page = { data: any[]; nextOffset: number | null; asOf: string };
type ReadPage = (tool: string, query: Record<string, any>) => Promise<Page>;
export interface MasterReportContent {
  content: [
    { type: 'text'; text: string },
    { type: 'resource'; resource: { uri: string; mimeType: 'text/csv; charset=utf-8'; blob: string } },
  ];
}
const PAGE_SIZE = 100;
const MAX_PAGES = 6;
const MAX_OFFSET = 10_000;
const DAY = 86_400_000;
const record = (value: unknown): value is Query =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const invalid = (): never => {
  throw new AgentApiError(
    400,
    'INVALID_REPORT_QUERY',
    'Provide an exact branch ID, a canonical offset and, for a roster, 1–31 inclusive Hong Kong calendar dates.',
  );
};
const unavailable = (): never => {
  throw new AgentApiError(
    503,
    'REPORT_DATA_UNAVAILABLE',
    'The report data could not be confirmed. No file was generated and no changes were requested.',
  );
};
function identity(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 200 &&
    value.trim() === value &&
    value !== '*' &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}
function calendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const stamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value;
}
function timestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    calendarDate(value.slice(0, 10)) &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}
function offsetValue(value: unknown): number {
  if (value === undefined) return 0;
  if ((typeof value !== 'number' && typeof value !== 'string') || !/^(?:0|[1-9]\d*)$/.test(String(value)))
    return invalid();
  const offset = Number(value);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > MAX_OFFSET || Object.is(value, -0)) return invalid();
  return offset;
}
function authorize(principal: AgentPrincipal, scope: AgentScope) {
  requireAgentScope(principal, scope);
  const grant = principal.scopeGrants?.[scope];
  if (
    !identity(principal.ownerId) ||
    principal.ownerRole !== 'master' ||
    !grant?.branchIds.includes('*') ||
    !grant.userIds.includes('*')
  ) {
    throw new AgentApiError(
      403,
      'MASTER_REQUIRED',
      'An active personal Master key with the global report read grant is required.',
    );
  }
}
function csvCell(value: string | number): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return unavailable();
    return String(value);
  }
  if (typeof value !== 'string' || /[\u0000\u000b\u000c]/.test(value)) return unavailable();
  // Quote CSV syntax and force formula-like or numeric-looking text to remain
  // text in spreadsheets. This preserves leading zeros / long numeric IDs.
  const guarded =
    /^[\s\p{Cf}]*[=+\-@]/u.test(value) || /^[\t\r\n]/.test(value) || /^\s*(?:\d|\.\d)/u.test(value)
      ? "'" + value
      : value;
  return '"' + guarded.replace(/"/g, '""') + '"';
}

/** On-demand bounded live reads. Never mutates, performs calculations, fetches
 * arbitrary links, or claims multi-page results are one consistent snapshot. */
export async function buildMasterReport(
  name: string,
  principal: AgentPrincipal,
  query: Query,
  readPage: ReadPage,
): Promise<MasterReportContent> {
  if (!['exportMasterStocktakeSheet', 'exportMasterShiftRoster'].includes(name)) {
    throw new AgentApiError(400, 'UNKNOWN_REPORT', 'This report is not available.');
  }
  const stock = name === 'exportMasterStocktakeSheet';
  authorize(principal, stock ? 'inventory:read' : 'shifts:read');
  const allowed = stock ? ['branchId', 'offset'] : ['branchId', 'fromDate', 'toDate', 'offset'];
  if (!record(query) || Object.keys(query).some((key) => !allowed.includes(key)) || !identity(query.branchId))
    return invalid();
  const branchId = query.branchId;
  const offset = offsetValue(query.offset);
  let interval: { fromDate: string; toDate: string; timeZone: 'Asia/Hong_Kong' } | undefined;
  if (!stock) {
    if (!calendarDate(query.fromDate) || !calendarDate(query.toDate)) return invalid();
    const days = (Date.parse(query.toDate + 'T00:00:00Z') - Date.parse(query.fromDate + 'T00:00:00Z')) / DAY + 1;
    if (days < 1 || days > 31) return invalid();
    interval = { fromDate: query.fromDate, toDate: query.toDate, timeZone: 'Asia/Hong_Kong' };
  }
  const rows: any[] = [];
  const seen = new Set<string>();
  let cursor = offset,
    nextOffset: number | null = offset;
  let readStartedAt = '',
    asOf = '';
  for (let count = 0; count < MAX_PAGES; count++) {
    let page: Page;
    try {
      page = await readPage(stock ? 'listInventory' : 'listShifts', {
        branchId,
        limit: PAGE_SIZE,
        offset: cursor,
        ...(interval ? { fromDate: interval.fromDate, toDate: interval.toDate, status: 'approved' } : {}),
      });
    } catch (error) {
      if (error instanceof AgentApiError) throw error;
      return unavailable();
    }
    if (!record(page) || !Array.isArray(page.data) || page.data.length > PAGE_SIZE || !timestamp(page.asOf))
      return unavailable();
    // Existing list endpoints end only after a confirmed empty page. A short
    // page may be a lower server row cap and must not end an export early.
    if (page.data.length === 0) {
      if (page.nextOffset !== null) return unavailable();
    } else if (
      !Number.isSafeInteger(page.nextOffset) ||
      page.nextOffset !== cursor + page.data.length ||
      page.nextOffset! > MAX_OFFSET
    )
      return unavailable();
    if (!readStartedAt) readStartedAt = page.asOf;
    asOf = page.asOf;
    for (const row of page.data) {
      if (!record(row) || row.branch_id !== branchId) return unavailable();
      const id = stock ? row.item_id : row.id;
      if (!identity(id) || seen.has(id)) return unavailable();
      if (
        interval &&
        (row.status !== 'approved' ||
          !calendarDate(row.shift_date) ||
          row.shift_date < interval.fromDate ||
          row.shift_date > interval.toDate)
      )
        return unavailable();
      seen.add(id);
      rows.push(row);
    }
    nextOffset = page.nextOffset;
    if (nextOffset === null) break;
    cursor = nextOffset;
  }
  const partial = nextOffset !== null;
  const sheet = stock
    ? stocktakeSheet(rows, branchId)
    : shiftRoster(rows, branchId, interval!.fromDate, interval!.toDate);
  const csv =
    '\ufeff' + [sheet.columns, ...sheet.rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  // Encode branch identity for a safe local filename; exact identity remains in
  // metadata and CSV. Avoid paths, executable extensions and caller filenames.
  const branchTag = /^[a-zA-Z0-9_-]{1,50}$/.test(branchId)
    ? branchId
    : createHash('sha256').update(branchId).digest('hex').slice(0, 16);
  const suffix = partial ? `partial-next-${nextOffset}` : offset > 0 ? 'continued-final' : 'complete';
  const fileName = `ICanCode_${stock ? 'Stocktake' : 'ShiftRoster'}_${branchTag}${interval ? `_${interval.fromDate}_${interval.toDate}` : ''}_offset-${offset}_${suffix}.csv`;
  if (Buffer.byteLength(csv, 'utf8') > 8 * 1024 * 1024) {
    throw new AgentApiError(
      413,
      'REPORT_TOO_LARGE',
      'The report exceeds the download limit. No file was generated.',
    );
  }
  const metadata = {
    report: name,
    branchId,
    ...(interval ? { interval } : {}),
    readStartedAt,
    asOf,
    offset,
    nextOffset,
    partial,
    continued: offset > 0,
    complete: offset === 0 && !partial,
    sourceRowCount: rows.length,
    rowCount: sheet.rows.length,
    fileName,
    snapshot: false,
    instructions: [
      partial
        ? '部分清單：尚未讀取完畢，不能當作全分校完整報表。使用相同條件及 nextOffset 繼續。'
        : '本段已讀到確認完結的空頁。',
      offset > 0 ? '本檔從指定 offset 開始，不包含之前頁面。' : '',
      '資料分頁讀取期間可能變更，並非同一時間快照。報表沒有更新任何記錄或計算薪資／庫存差異。',
      '請解碼 resource.blob 並以 fileName 私人交付 CSV，不要公開上載或分享連結。',
      'CSV 為 UTF-8 BOM；公式樣式及數字樣式文字加單引號保護，識別碼不可按數值轉換。',
    ]
      .filter(Boolean)
      .join(' '),
  };
  return {
    content: [
      { type: 'text', text: JSON.stringify(metadata) },
      {
        type: 'resource',
        resource: {
          uri: `icancode://reports/${fileName}`,
          mimeType: 'text/csv; charset=utf-8',
          blob: Buffer.from(csv, 'utf8').toString('base64'),
        },
      },
    ],
  };
}
