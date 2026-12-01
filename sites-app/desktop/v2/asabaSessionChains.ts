import type { AgentSessionSummary } from "../../app/asaba-agent-types";

export function groupAsabaSessionChains(sessions: readonly AgentSessionSummary[]) {
  const byId = new Map(sessions.map((session) => [session.sessionId, session]));
  const next = new Map<string, string>();
  for (const { sessionId, sourceSessionId } of sessions) {
    if (!sourceSessionId || !byId.has(sourceSessionId) || next.has(sourceSessionId)) continue;
    const visited = new Set<string>();
    let ancestor: string | undefined = sourceSessionId;
    while (ancestor && !visited.has(ancestor)) {
      visited.add(ancestor);
      ancestor = byId.get(ancestor)?.sourceSessionId;
    }
    if (!visited.has(sessionId)) next.set(sourceSessionId, sessionId);
  }
  const groups = sessions.filter(({ sessionId }) => !next.has(sessionId))
    .map((session) => ({ session, archived: [] as AgentSessionSummary[] }));
  const byRoot = new Map(groups.map((group) => [group.session.sessionId, group]));
  for (const session of sessions) {
    let root = session.sessionId;
    while (next.has(root)) root = next.get(root)!;
    if (root !== session.sessionId) byRoot.get(root)?.archived.push(session);
  }
  return groups;
}
