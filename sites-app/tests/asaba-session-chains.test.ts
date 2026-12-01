import assert from "node:assert/strict";
import test from "node:test";
import type { AgentSessionSummary } from "../app/asaba-agent-types";
import { groupAsabaSessionChains } from "../desktop/v2/asabaSessionChains";

const session = (sessionId: string, sourceSessionId?: string): AgentSessionSummary => ({
  sessionId, sourceSessionId, title: sessionId, running: false, turnCount: 1,
  projectId: null, projectTitle: null, createdAt: "", updatedAt: "", preview: "",
});
const layout = (...sessions: AgentSessionSummary[]) => groupAsabaSessionChains(sessions)
  .map(({ session, archived }) => [session.sessionId, ...archived.map(({ sessionId }) => sessionId)]);

test("archives a single predecessor and preserves unrelated sessions", () => {
  assert.deepEqual(layout(session("unrelated"), session("B", "A"), session("A")), [["unrelated"], ["B", "A"]]);
});

test("archives a whole chain in input order and restores the predecessor when its successor is deleted", () => {
  const a = session("A");
  const b = session("B", "A");
  const c = session("C", "B");
  assert.deepEqual(layout(c, b, a), [["C", "B", "A"]]);
  assert.deepEqual(layout(c, a, b), [["C", "A", "B"]]);
  assert.deepEqual(layout(b, a), [["B", "A"]]);
  assert.deepEqual(layout(c, a), [["C"], ["A"]]);
});

test("the newest fork claims the shared source once, preserving the other continuation", () => {
  const a = session("A");
  const b1 = session("B1", "A");
  const b2 = session("B2", "A");
  assert.deepEqual(layout(b2, b1, a), [["B2", "A"], ["B1"]]);
  assert.deepEqual(layout(b1, b2, a), [["B1", "A"], ["B2"]]);
});

test("keeps cycles, self-references and missing sources from hiding sessions", () => {
  assert.deepEqual(layout(session("A", "B"), session("B", "A"), session("S", "S"), session("X", "missing")),
    [["A"], ["B"], ["S"], ["X"]]);
});
