import type { AsabaJob } from "./companion-types";

export type ResearchSource = {
  id: string; url: string; title: string; excerpt: string; date: string | null; accessedAt: string; readAt: string | null;
};
export type ResearchReport = {
  sources: ResearchSource[];
  findings: { text: string; sourceIds: string[] }[];
  positions: { sourceId: string; company: string; role: string; requirements: string[] }[];
  limitations: string[];
  nextAction: string;
};
export type DocumentReport = {
  issues: { location: string; property: string; actual: string; expected: string }[];
  manual: string[]; omitted: number; checked: number; nextAction: string;
};
export type WorkerArchive = { jobId: string; projectId: string; action: string };

export function jobStatusLabel(job: AsabaJob) {
  if (job.agent === "codex") return null;
  return ({
    queued: "等候执行", running: "处理中", recovering: "检查上次进度", review: "成果待确认", reviewed: "已归档",
    completed: "已完成", interrupted: "已中断", cancelled: "已取消", failed: "处理失败",
  })[job.state];
}

export function workerArchiveContent(job: AsabaJob) {
  if (!job.report || job.agent === "codex" || job.agent === "career") throw new Error("委托还没有可直接归档的成果。");
  if (job.agent === "document") {
    const report = job.report as DocumentReport;
    return {
      title: "论文格式检查",
      body: [`已比对 ${report.checked} 项属性，发现 ${report.issues.length + report.omitted} 处差异。`,
        ...report.issues.slice(0, 30).map(item => `${item.location} · ${item.property}：${item.actual} → ${item.expected}`),
        ...(report.issues.length + report.omitted > 30 ? ["其余差异可在本机委托里核对。"] : []),
        ...report.manual.slice(0, 10).map(item => `待核对 · ${item}`)].join("\n"),
      urls: [],
    };
  }
  const report = job.report as ResearchReport;
  const sourceLabel = (id: string) => `[${id}]`;
  return {
    title: job.title,
    body: [`来源 ${report.sources.length} 条，识别岗位 ${report.positions.length} 条。`,
      ...report.findings.map(item => `${item.text} ${item.sourceIds.map(sourceLabel).join(" ")}`),
      ...report.positions.map(item => `${sourceLabel(item.sourceId)} ${item.company} · ${item.role} · ${item.requirements.join("、")}`),
      ...report.limitations.map(item => `局限 · ${item}`),
      ...report.sources.map(source => `${sourceLabel(source.id)} ${source.title} · 发布 ${source.date?.slice(0, 10) ?? "未知"} · 查阅 ${(source.readAt || source.accessedAt).slice(0, 10)} · ${source.readAt ? "已读取正文" : "仅搜索摘要"}`)].join("\n"),
    urls: report.sources.map(source => source.url),
  };
}
