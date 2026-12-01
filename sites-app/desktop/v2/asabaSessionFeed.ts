import type { AgentSessionView, AsabaActionCard, AsabaAgentEvent } from "../../app/asaba-agent-types";

export type AgentRunItem = AgentSessionView["runs"][number];
type Delta = Extract<AsabaAgentEvent, { kind: "delta" }>;
type CardEvent = Extract<AsabaAgentEvent, { kind: "action_card" }>;

export type SessionFeed = {
  sessionId: string;
  handoffBrief?: string;
  sourceSessionId?: string;
  runs: AgentRunItem[];
  pending: Delta[];
};

export function emptySessionFeed(sessionId: string): SessionFeed {
  return { sessionId, runs: [], pending: [] };
}

export function projectSessionId(projectId: string) {
  return `project:${projectId}`;
}

export function routeAgentEvent(event: AsabaAgentEvent, currentSessionId: string) {
  if (event.sessionId === currentSessionId) return "current";
  return event.kind === "done" || event.kind === "error" || event.kind === "workspace_changed" ? "refresh" : "ignore";
}

export function applySessionDelta(feed: SessionFeed, event: Delta): SessionFeed {
  if (event.sessionId !== feed.sessionId) return feed;
  const run = feed.runs.find(({ runId }) => runId === event.runId);
  if (run && run.status !== "running") return feed;
  if (!run || event.textOffset > run.assistantText.length) {
    return { ...feed, pending: [...feed.pending, event] };
  }
  const suffix = event.text.slice(run.assistantText.length - event.textOffset);
  if (!suffix) return feed;
  return {
    ...feed,
    runs: feed.runs.map((item) => item === run ? { ...run, assistantText: run.assistantText + suffix } : item),
  };
}

export function mergeSessionHistory(feed: SessionFeed, view: AgentSessionView): SessionFeed {
  if (view.sessionId !== feed.sessionId) return feed;
  const previous = new Map(feed.runs.map((run) => [run.runId, run]));
  const runs = view.runs.map((run) => {
    const live = previous.get(run.runId);
    if (run.status === "running" && live && live.assistantText.length > run.assistantText.length) {
      return { ...run, assistantText: live.assistantText };
    }
    return run;
  });
  return [...feed.pending].sort((a, b) => a.textOffset - b.textOffset)
    .reduce(applySessionDelta, { sessionId: feed.sessionId, handoffBrief: view.handoffBrief,
      sourceSessionId: view.sourceSessionId, runs, pending: [] });
}

function cardKey(card: AsabaActionCard) {
  return card.type === "worker_result" ? `result:${card.jobId}` : `card:${card.id}`;
}

export function applySessionCard(feed: SessionFeed, event: CardEvent): SessionFeed {
  if (event.sessionId !== feed.sessionId) return feed;
  const key = cardKey(event.card);
  return {
    ...feed,
    runs: feed.runs.map((run) => {
      if (run.runId !== event.runId) return run;
      const index = run.cards.findIndex((card) => cardKey(card) === key);
      const cards = [...run.cards];
      if (index < 0) cards.push(event.card);
      else cards[index] = event.card;
      return { ...run, cards };
    }),
  };
}
