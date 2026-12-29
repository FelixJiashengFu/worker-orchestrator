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
