export interface Summary {
  round: number;
  method: string;
  pairs: number;
  baselineMean: number;
  candidateMean: number;
  improvement: number;
  wins: number;
  ties: number;
  losses: number;
  pairedSD: number | null;
  minImprovement: number;
  maxImprovement: number;
}
export interface Assessment {
  metric: string;
  unit: string;
  direction: "minimize" | "maximize";
  rounds: Summary[];
  complete: boolean;
  manuscriptChecked: boolean;
}

// Keep user data in plain text. The browser renders these strings via
// textContent, never through an HTML interpreter.
export const line = (v: unknown) =>
  String(v).replace(/[\r\n|]/g, " ").replace(
    /[<>]/g,
    (c) => c === "<" ? "&lt;" : "&gt;",
  );
export function evidenceTable(summary: Assessment) {
  return [
    "## Paired measurements",
    "",
    line(summary.metric) + " (" + line(summary.unit) + ", " +
    summary.direction +
    "). Positive improvement favors the candidate. SD describes paired differences.",
    "",
    "| Round | Pairs | Baseline | Candidate | Improvement | Paired SD | Wins / ties / losses |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...summary.rounds.map((r) =>
      "| [R" + r.round + "] | " +
      [
        r.pairs,
        r.baselineMean,
        r.candidateMean,
        r.improvement,
        r.pairedSD ?? "n/a",
        r.wins + " / " + r.ties + " / " + r.losses,
      ].join(" | ") + " |"
    ),
  ].join("\n");
}
