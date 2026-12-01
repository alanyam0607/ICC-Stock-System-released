import { AgentApiError, type AgentDatabase } from './agentTypes';

export type AgentPrivilegedDatabase = AgentDatabase & { rpc(name: string): any };

/** Personal credentials must never trust a publicly writable account directory. */
export async function assertAgentIdentityProtected(database: AgentPrivilegedDatabase | null): Promise<void> {
  if (!database) throw new AgentApiError(503, 'AGENT_MANAGEMENT_NOT_CONFIGURED', 'Personal agent access is not enabled yet.');
  let result: any;
  try {
    result = await database.rpc('agent_identity_is_protected').abortSignal(AbortSignal.timeout(10_000));
  } catch { /* A missing/failed guard is not permission to issue credentials. */ }
  if (result?.error || result?.data !== true) {
    throw new AgentApiError(503, 'AGENT_IDENTITY_NOT_READY', 'Personal agent access is awaiting account permission protection.');
  }
}
