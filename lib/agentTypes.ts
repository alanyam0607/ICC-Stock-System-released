export const AGENT_SCOPES = [
  'directory:read',
  'inventory:read',
  'stock-ledger:read',
  'stock-ledger-all:read',
  'stock-restock:write',
  'stock-adjust:write',
  'stock-transfer:write',
  'sales:write',
  'courses:read',
  'attendance:read',
  'shifts:read',
  'requests:read',
  'distributions:read',
  'distributions:write',
  'competitions:read',
  'competitions:write',
  'demo-assets:read',
  'demo-assets:write',
  'progress:write',
  'shifts:write',
  'branch-shifts:write',
  'requests:write',
  'hq-applications:write',
  'accounts:read',
  'accounts:write',
  'certificates:read',
  'certificates:write',
  'exams:read',
  'exams:write',
  'parts:write',
  'expenses:read',
  'expenses:write',
  'course-checkin:write',
  'my-course-leave:write',
  'applications-review:read',
  'applications-review:write',
  'expenses-review:read',
  'expenses-review:write',
  'shifts-review:read',
  'shifts-review:write',
  'competitions-review:read',
  'competitions-review:write',
  'courses-manage:read',
  'courses-manage:write',
  'course-leave:write',
] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

export interface AgentScopeGrant {
  branchIds: string[];
  userIds: string[];
  fromBranchIds?: string[];
}

export interface AgentPrincipal {
  id: string;
  scopes: AgentScope[];
  branchIds: string[];
  userIds: string[];
  ownerId?: string;
  ownerRole?: string;
  scopeGrants?: Partial<Record<AgentScope, AgentScopeGrant>>;
  requestFromBranchIds?: string[];
}

/** Server-derived per-operation grants, never request-body role/branch claims. */
export function agentScopePrincipal(principal: AgentPrincipal, scope: AgentScope): AgentPrincipal {
  const grant = principal.scopeGrants?.[scope];
  if (!grant) return principal;
  return {
    ...principal,
    branchIds: grant.branchIds,
    userIds: grant.userIds,
    requestFromBranchIds: grant.fromBranchIds ?? principal.requestFromBranchIds,
  };
}

export interface AgentDatabase {
  from(table: string): any;
  rpc?(name: string, args: Record<string, unknown>): any;
}

export function reviewReadScope(scope: AgentScope): AgentScope | undefined {
  if (
    scope === 'stock-restock:write' ||
    scope === 'stock-adjust:write' ||
    scope === 'stock-transfer:write' ||
    scope === 'sales:write'
  )
    return 'inventory:read';
  if (scope === 'course-leave:write') return 'courses-manage:read';
  if (scope === 'branch-shifts:write') return 'shifts:read';
  if (scope === 'hq-applications:write') return 'requests:read';
  if (scope === 'distributions:write') return 'distributions:read';
  if (scope === 'competitions:write') return 'competitions:read';
  if (scope === 'demo-assets:write') return 'demo-assets:read';
  return scope.endsWith('-review:write') || scope === 'courses-manage:write'
    ? (scope.replace(':write', ':read') as AgentScope)
    : undefined;
}

export class AgentApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AgentApiError';
  }
}

export function requireAgentScope(principal: AgentPrincipal, scope: AgentScope): void {
  if (!principal.scopes.includes(scope))
    throw new AgentApiError(403, 'INSUFFICIENT_SCOPE', `Required scope: ${scope}`);
}

export function agentAllows(allowed: readonly string[], id: string): boolean {
  return allowed.includes('*') || allowed.includes(id);
}
