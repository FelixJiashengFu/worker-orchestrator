// CLI events and older run files may report numeric strings or fractions.
// Normalize each component before adding it to a step or attempt total.
export type Usage = { input: number; output: number; cacheRead: number };

export function tokenCount(value: unknown): number {
  if (typeof value !== "number" && typeof value !== "string") return 0;
  const n = Math.round(Number(value));
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, 1e12) : 0;
}

export function usageCounts(usage: Usage): Usage {
  return {
    input: tokenCount(usage.input),
    output: tokenCount(usage.output),
    cacheRead: tokenCount(usage.cacheRead),
  };
}

export function usageSummary(run: { tasks: { attempts: { usage?: Usage }[] }[]; maxTokens?: number }) {
  let reported = 0, attempts = 0, covered = 0;
  for (const task of run.tasks) {
    for (const { usage } of task.attempts) {
      attempts++;
      const tokens = tokenCount(usage?.input) + tokenCount(usage?.output);
      if (tokens > 0) {
        reported += tokens;
        covered++;
      }
    }
  }
  return { reported: covered ? reported : null, covered, attempts, ...(run.maxTokens ? { limit: run.maxTokens } : {}) };
}
