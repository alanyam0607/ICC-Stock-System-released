export const AGENT_SCOPES = [
  'directory:read', 'inventory:read', 'courses:read', 'attendance:read',
  'shifts:read', 'requests:read', 'progress:write', 'shifts:write', 'requests:write',
  'accounts:read', 'accounts:write', 'certificates:read', 'certificates:write', 'exams:read', 'exams:write', 'parts:write',
  'expenses:read', 'expenses:write', 'course-checkin:write',
] as const;
export type AgentScope = typeof AGENT_SCOPES[number];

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
  scopeGrants?: Partial<Record<AgentScope, AgentScopeGrant>>;
  requestFromBranchIds?: string[];
}

/** Server-derived per-operation grants, never request-body role/branch claims. */
export function agentScopePrincipal(principal: AgentPrincipal, scope: AgentScope): AgentPrincipal {
  const grant = principal.scopeGrants?.[scope];
  if (!grant) return principal;
  return { ...principal, branchIds: grant.branchIds, userIds: grant.userIds,
    requestFromBranchIds: grant.fromBranchIds ?? principal.requestFromBranchIds };
}

export interface AgentDatabase { from(table: string): any }

export class AgentApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = 'AgentApiError';
  }
}

export function requireAgentScope(principal: AgentPrincipal, scope: AgentScope): void {
  if (!principal.scopes.includes(scope)) throw new AgentApiError(403, 'INSUFFICIENT_SCOPE', `Required scope: ${scope}`);
}

export function agentAllows(allowed: readonly string[], id: string): boolean {
  return allowed.includes('*') || allowed.includes(id);
}
