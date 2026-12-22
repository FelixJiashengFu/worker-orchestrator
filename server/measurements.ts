// A deliberately small, strict dialect: one paired case per row, a shared
// baseline and 1..3 candidate columns. No locale guessing or formula evaluation.
import { core } from "./core.ts";
import { type Assessment, evidenceTable } from "./study-format.ts";
import type { Row } from "./rpc.ts";

function detectDelimiter(headerLine: string): "\t" | "," {
  let quoted = false;
  for (let i = 0; i < headerLine.length; i++) {
    const c = headerLine[i];
    if (c === '"') {
      if (quoted && headerLine[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (!quoted && c === "\t") {
      return "\t";
    }
  }
  return ",";
}

function readTable(csv: string) {
  const text = csv.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trimEnd();
  const delimiter = detectDelimiter(text.split("\n", 1)[0]);
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false, closed = false;
  for (let i = 0; i <= text.length; i++) {
    const c = i === text.length ? "\n" : text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else if (c === "\n") {
        throw new Error("每条记录请单独占一行，检查引号是否闭合。");
      } else field += c;
    } else if (c === delimiter || c === "\n") {
      row.push(field.trim());
      field = "";
      closed = false;
      if (row.length > 5) throw new Error("基线后可添加 1 至 3 个方案列。");
      if (c === "\n") {
        rows.push(row);
        row = [];
        if (rows.length > 1001) throw new Error("最多比较 1000 对数据。");
      }
    } else if (closed) throw new Error("引号与分隔符之间有多余字符。");
    else if (c === '"') {
      if (field) {
        throw new Error("请检查第 " + (rows.length + 1) + " 行的引号。");
      }
      quoted = true;
    } else field += c;
  }
  return rows;
}

function numberCell(text: string, row: number, column: number) {
  if (
    !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) ||
    !Number.isFinite(Number(text))
  ) {
    throw new Error(
      "第 " + row + " 行、第 " + column + " 列需要有限数值。空白值不能当作 0。",
    );
  }
  return Number(text);
}

export function analyzeTable(a: Row) {
  const { csv, metric, unit, direction } = a;
  if (
    typeof csv !== "string" || !csv.trim() ||
    new TextEncoder().encode(csv).length > 1_000_000
  ) throw new Error("请提供 1 MB 以内的 CSV 或 TSV 数据。");
  if (
    typeof metric !== "string" || typeof unit !== "string" || !metric.trim() ||
    !unit.trim() || metric.length > 120 || unit.length > 48
  ) throw new Error("请填写指标和单位。");
  if (direction !== "minimize" && direction !== "maximize") {
    throw new Error("请选择指标方向。");
  }
  const [header, ...rows] = readTable(csv);
  if (
    header.length < 3 || !rows.length || !/^caseid$/i.test(header[0]) ||
    !/^baseline$/i.test(header[1]) ||
    header.some((h) => !h || h.length > 100) ||
    new Set(header.map((h) => h.toLowerCase())).size !== header.length
  ) {
    throw new Error("首行需要 caseId、baseline 和 1 至 3 个不同的方案名。");
  }
  const seen = new Set<string>();
  const pairs = rows.map((row, i) => {
    if (row.length !== header.length || !row[0] || seen.has(row[0])) {
      throw new Error(
        "检查第 " + (i + 2) + " 行的列数和样本编号。编号必须唯一。",
      );
    }
    seen.add(row[0]);
    return {
      caseId: row[0],
      values: row.slice(1).map((x, j) => numberCell(x, i + 2, j + 2)),
    };
  });
  const rounds = header.slice(2).map((method, i) => ({
    method,
    environment: "Imported paired table",
    command:
      "Re-evaluate the exported evidence JSON with the research operation.",
    unit,
    observations: pairs.map(({ caseId, values }) => ({
      caseId,
      baseline: values[0],
      candidate: values[i + 1],
    })),
  }));
  const evidence = {
    study: {
      sources: [{
        kind: "dataset",
        ref: "repo:inputs/comparison.csv",
        title: "Imported paired table",
      }],
      rounds: rounds.length,
    },
    protocol: {
      hypothesis: "Compare each supplied column with the paired baseline.",
      baseline: header[1],
      method:
        "Descriptive paired comparison using all supplied rows. No independently verified protocol.",
      metric,
      unit,
      direction,
      cases: pairs.map((p) => p.caseId),
      sources: ["S1"],
    },
    rounds,
  };
  const summary = core<Assessment>("research", evidence);
  const methods = header.slice(2).map((name, i) =>
    "- [R" + (i + 1) + "] " + name.replace(/[<>]/g, "")
  ).join("\n");
  const markdown = "# 配对数据分析\n\n" + evidenceTable(summary) + "\n\n" +
    methods +
    "\n\n按原始编号配对。改善值为正表示优于基线，标准差来自配对差值。仅汇总导入的数据，未独立复现实验。\n";
  return { evidence, summary, markdown };
}
