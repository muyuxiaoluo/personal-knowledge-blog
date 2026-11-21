import type { ResearchReport } from "./asaba-worker";

export type CareerStage = { title: string; done: string; sourceIds: string[] };
export type CareerRoute = {
  title: string; outcome: string;
  gaps: { requirement: string; evidence: string; unknown: string; sourceIds: string[] }[];
  stages: CareerStage[]; nextAction: string;
};
export type CareerReport = { research: ResearchReport; route: CareerRoute | null };
export type CareerReview = {
  projectId: string | null; snapshot: string | null;
  title: string; outcome: string; stages: CareerStage[]; action: string;
};
export type CareerWrite = Omit<CareerReview, "stages"> & {
  jobId: string; stages: Array<Pick<CareerStage, "title" | "done">>; body: string; links: string[];
};

export function careerUnknown(value: string) {
  return /^(?:unknown|n\/?a|未知|不明)[。.]?$/iu.test(value.trim()) ? "需要补充与该要求相关的项目或技能证据。" : value;
}

export function careerArchiveText(report: CareerReport, review: CareerReview) {
  const citations = (ids: string[]) => ids.map(id => `[${id}]`).join(" ");
  return [
    "期望结果 · " + review.outcome.trim(),
    "岗位要求与能力差距",
    ...(report.route?.gaps.map(item => [`${item.requirement} ${citations(item.sourceIds)}`,
      item.evidence && `已提供的依据 · ${item.evidence}`, item.unknown && `待验证 · ${careerUnknown(item.unknown)}`].filter(Boolean).join("\n")) ?? []),
    ...review.stages.map(stage => `${stage.title} · ${stage.done} ${citations(stage.sourceIds)}`),
    ...report.research.limitations.map(item => `调研局限 · ${item}`),
    ...report.research.sources.map(item => `[${item.id}] ${item.title} · ${item.url}`),
  ].join("\n\n");
}
