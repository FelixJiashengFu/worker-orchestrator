// Deterministic CLI for the study integration test. No external models.
const prompt = await new Response(Deno.stdin.readable).text();
const id = prompt.match(/# Task ([\w-]+):/)?.[1];
if (!id) throw new Error("Missing task");
if (id === "proposal") {
  console.log("Proposed comparison. No observed outcomes.");
} else if (id.startsWith("survey-") || id === "hypothesis") {
  console.log("Inspect the two paired cases in [S1].");
} else {
  if (!prompt.includes("repo:inputs/data.csv")) {
    throw new Error("Catalog missing");
  }
  const dir = "research/";
  const read = (path: string) => Deno.readTextFileSync(dir + path);
  const write = (path: string, data: unknown) =>
    Deno.writeTextFileSync(
      dir + path,
      typeof data === "string" ? data : JSON.stringify(data),
    );
  if (id === "protocol") {
    Deno.mkdirSync(dir, { recursive: true });
    write("protocol.json", {
      hypothesis: "Lower error",
      baseline: "A",
      method: "B",
      metric: "error",
      unit: "mg/L",
      cases: ["one", "two"],
      direction: "minimize",
      sources: ["S1"],
    });
    console.log("Protocol ready");
  } else if (id.startsWith("experiment-")) {
    const round = Number(id.split("-")[1]);
    const folder = "round-" + round + "/";
    Deno.mkdirSync(dir + folder, { recursive: true });
    const code =
      'console.log(Deno.readTextFileSync("inputs/data.csv").trim());';
    const raw = Deno.readTextFileSync("inputs/data.csv");
    const observations = raw.trim().split(/\r?\n/).map((row) => {
      const [caseId, a, b] = row.split(",");
      return { caseId, baseline: Number(a), candidate: Number(b) };
    });
    write(folder + "run.ts", code);
    if (!prompt.includes("omit raw") || prompt.includes("restore raw")) {
      write(folder + "raw.txt", raw);
    }
    write(folder + "results.json", {
      method: "B",
      environment: "Deno",
      command: "deno run run.ts",
      unit: "mg/L",
      observations,
    });
    console.log("private author opinion");
  } else if (id === "analysis") {
    if (!prompt.includes('"improvement":-0.5')) {
      throw new Error("Recomputed effects missing");
    }
    console.log("The mean error increased.");
  } else if (id === "manuscript") {
    write(
      "manuscript.md",
      "# Paired study\n\nData [S1]. Error increased [R1]." +
        (prompt.includes('"rounds":2') ? " Also [R2]." : ""),
    );
    console.log("Drafted");
  } else if (id.startsWith("peer-") || id.startsWith("check-")) {
    const data = JSON.parse(read("round-1/results.json"));
    if (
      prompt.includes("private author opinion") ||
      data.observations.length !== 2
    ) Deno.exit(2);
    console.log("Recomputed the two pairs and checked the artifacts.");
    console.log(
      prompt.includes("dissent") && !prompt.includes("fixture-correction-applied")
        ? "VERDICT: REVISE"
        : "VERDICT: PASS",
    );
  } else Deno.exit(5);
}
