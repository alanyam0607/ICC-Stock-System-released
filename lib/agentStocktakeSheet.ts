import { AgentApiError } from './agentTypes';

export interface StocktakeSheet {
  columns: string[];
  rows: (string | number)[][];
}

// The same non-physical categories excluded by the Portal Stocktake page.
const excludedCategories = new Set(['account', 'certificate', 'exam', 'non-stock', 'part']);
const columns = ['分校 ID', '物資 ID', '物資名稱', 'SKU', '系統數量', '實盤數量', '差異', '備註'];
const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 200 &&
  value.trim() === value &&
  value !== '*' &&
  !/[\u0000-\u001f\u007f]/.test(value);
const invalidData = (): never => {
  // Do not echo source records, item metadata or unexpected values in an error.
  throw new AgentApiError(
    502,
    'STOCKTAKE_DATA_INVALID',
    'The stocktake worksheet could not be confirmed. Reload the inventory and try again.',
  );
};

/** Pure worksheet projection of one fully fetched, authorized listInventory scope.
 * No costs, formulae or pre-filled physical counts. CSV escaping belongs to the
 * download layer; callers must never treat this worksheet as a stock mutation.
 */
export function stocktakeSheet(input: any[], branchId: string): StocktakeSheet {
  if (!validId(branchId))
    throw new AgentApiError(400, 'INVALID_BRANCH', 'Provide one exact branch ID for the stocktake worksheet.');
  if (!Array.isArray(input)) return invalidData();

  const seen = new Set<string>();
  const rows: (string | number)[][] = [];
  for (const row of input) {
    if (
      !object(row) ||
      !validId(row.branch_id) ||
      row.branch_id !== branchId ||
      !validId(row.item_id) ||
      typeof row.quantity !== 'number' ||
      !Number.isInteger(row.quantity) ||
      row.quantity < -2147483648 ||
      row.quantity > 2147483647 ||
      seen.has(row.item_id)
    )
      return invalidData();
    seen.add(row.item_id);

    const item = row.item;
    if (item == null) {
      // A completed catalogue lookup can legitimately return an orphan stock
      // row. Keep its exact identity and balance so it is not silently omitted.
      rows.push([branchId, row.item_id, '【品項資料缺失】', '', row.quantity, '', '', '']);
      continue;
    }
    if (!object(item) || !validId(item.id) || item.id !== row.item_id) return invalidData();
    for (const field of ['name', 'sku', 'category']) {
      if (item[field] != null && typeof item[field] !== 'string') return invalidData();
    }
    // Validate every identity/quantity before filtering non-physical rows. A
    // foreign branch or duplicate must never hide behind an excluded category.
    if (
      excludedCategories.has(
        String(item.category ?? '')
          .trim()
          .toLowerCase(),
      )
    )
      continue;
    const name = typeof item.name === 'string' && item.name.trim() ? item.name : '【物資名稱未設定】';
    // Existing Portal SKU strings can carry a non-display suffix after :::.
    const sku = typeof item.sku === 'string' ? item.sku.split(':::')[0] : '';
    rows.push([branchId, row.item_id, name, sku, row.quantity, '', '', '']);
  }
  return { columns: [...columns], rows };
}
