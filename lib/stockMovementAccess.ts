import { UserRole } from '../types';

export type StockMovementViewer = { role?: string; branchId?: string } | null | undefined;

export const canViewStockMovements = (viewer: StockMovementViewer) =>
  viewer?.role === UserRole.MASTER || viewer?.role === UserRole.ADMIN;

/** Normal app reads only; database authorization remains a separate boundary. */
export function stockMovementBranch(viewer: StockMovementViewer): string | null {
  if (!canViewStockMovements(viewer)) throw new Error('只有校長及分校管理員可查看庫存流水帳。');
  if (viewer?.role === UserRole.MASTER) return null;
  if (!viewer?.role || typeof viewer.branchId !== 'string' || !viewer.branchId.trim()) {
    throw new Error('未能確認所屬分校，請重新登入後再試。');
  }
  return viewer.branchId;
}

export function scopeStockMovementQuery<T extends { eq(column: string, value: string): T }>(query: T, viewer: StockMovementViewer): T {
  const branchId = stockMovementBranch(viewer);
  return branchId === null ? query : query.eq('branch_id', branchId);
}

/** null skips subscription; undefined retains the Master's existing all-branch feed. */
export function stockMovementRealtimeFilter(viewer: StockMovementViewer): string | null | undefined {
  if (!canViewStockMovements(viewer)) return null;
  try {
    const branchId = stockMovementBranch(viewer);
    if (branchId === null) return undefined;
    // REST supports arbitrary exact IDs. Unsupported Realtime filter syntax
    // must disable this feed rather than accidentally subscribe to all rows.
    return /^[A-Za-z0-9_-]+$/.test(branchId) ? `branch_id=eq.${branchId}` : null;
  } catch { return null; }
}

export function matchesStockMovementBranch(viewer: StockMovementViewer, row: { branch_id?: unknown } | null | undefined): boolean {
  if (!row) return false;
  try {
    const branchId = stockMovementBranch(viewer);
    return branchId === null || row.branch_id === branchId;
  } catch { return false; }
}
