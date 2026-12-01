export function nextRevision(expected: string, now: string) {
  const revision = Date.parse(expected);
  return Number.isFinite(revision) && revision >= Date.parse(now) ? new Date(revision + 1).toISOString() : now;
}
