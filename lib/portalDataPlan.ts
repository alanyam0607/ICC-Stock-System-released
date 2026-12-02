import { BranchType, UserRole } from '../types';
import { canViewStockMovements } from './stockMovementAccess';

/** Complete App-owned tables. Page-owned reads keep their existing schema. */
export const PORTAL_DATA_TABLES = [
  'branches', 'users', 'announcements', 'inventory_items', 'stocks',
  'applications', 'distribution_records', 'stock_movements',
  'competitions', 'competition_registrations', 'attendance_logs',
] as const;
export type PortalDataTable = typeof PORTAL_DATA_TABLES[number];

export interface PortalDataPlanRequest {
  role: UserRole | null | undefined;
  activeTab: string;
  branchType?: BranchType;
  publicCourse?: boolean;
  tutorInvite?: boolean;
  /** Opt in only when fetching sidebar badges; page loads do not require them. */
  includeBadges?: boolean;
}

const BASE: readonly PortalDataTable[] = ['branches', 'users'];
const DASHBOARD: readonly PortalDataTable[] = [
  'announcements', 'inventory_items', 'stocks', 'applications',
  'distribution_records', 'stock_movements',
];
// Dependencies of the original 1882de0 pages, including secondary tabs and
// actions. This is a read plan, never a substitute for navigation permissions.
const PAGE_DATA: Record<string, readonly PortalDataTable[]> = {
  dashboard: DASHBOARD,
  inventory: ['inventory_items', 'stocks', 'stock_movements'],
  attendance: ['attendance_logs'],
  transfer: ['inventory_items', 'stocks'],
  sales: ['inventory_items', 'stocks'],
  distribution: ['inventory_items', 'stocks', 'applications', 'distribution_records'],
  applications: ['inventory_items', 'stocks', 'applications'],
  accountApps: ['inventory_items', 'stocks', 'applications', 'distribution_records'],
  tqukApps: ['applications'],
  partsApp: ['inventory_items', 'applications'],
  competitions: ['competitions', 'competition_registrations'],
  demoAssets: ['inventory_items', 'stocks'],
  stocktake: ['inventory_items', 'stocks', 'stock_movements'],
  movements: ['inventory_items', 'stocks', 'stock_movements'],
  itemManagement: ['inventory_items'],
  // Creating a new branch initializes every catalogue item.
  userManagement: ['inventory_items'],
  // These pages load their own business tables after mounting.
  resourceLibrary: [], tutorTraining: [], tutorShifts: [], schoolCourses: [],
  payrollAudit: [], expenseClaims: [], certSplitter: [], agentConnections: [],
};

export function getPortalBadgeDataPlan(request: PortalDataPlanRequest): PortalDataTable[] {
  if (!request.role || request.publicCourse || request.tutorInvite || request.branchType === BranchType.WAREHOUSE) return [];
  const needed = new Set<PortalDataTable>();
  if ([UserRole.MASTER, UserRole.ADMIN].includes(request.role)) {
    needed.add('applications'); needed.add('competition_registrations');
  }
  if ([UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR, UserRole.TERMINAL].includes(request.role)) needed.add('distribution_records');
  return PORTAL_DATA_TABLES.filter(table => needed.has(table));
}

/**
 * Refresh this whole plan before rendering a newly entered page. Keep the last
 * confirmed arrays on failure, but do not mark the new page ready or replace
 * tables omitted from this plan with empty arrays. Badges remain unknown until
 * their own complete table has been confirmed. No role/branch row filters here.
 */
export function getPortalDataPlan(request: PortalDataPlanRequest): PortalDataTable[] {
  if (request.publicCourse) return [];
  if (request.tutorInvite) return ['branches'];
  if (!request.role) return ['branches', 'announcements'];
  const needed = new Set<PortalDataTable>([...BASE, ...(PAGE_DATA[request.activeTab] ?? DASHBOARD)]);
  if (request.includeBadges) getPortalBadgeDataPlan(request).forEach(table => needed.add(table));
  if (!canViewStockMovements({ role: request.role })) needed.delete('stock_movements');
  return PORTAL_DATA_TABLES.filter(table => needed.has(table));
}
