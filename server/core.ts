// The same Rust library powers the CLI and all plugin hosts. No WASI imports,
// subprocess, network, toolchain or filesystem access inside the decision engine.
// https://docs.deno.com/runtime/reference/wasm/
const module = new WebAssembly.Module(Deno.readFileSync(new URL("./worker_orchestrator.wasm", import.meta.url)));
const encoder = new TextEncoder();
const decoder = new TextDecoder();
interface Core {
  memory: WebAssembly.Memory;
  reserve(n: number): number;
  invoke(): number;
  response(): number;
}

export function core<T>(op: string, input: unknown): T {
  // A report cut in the middle of an emoji leaves half a character, which is not valid JSON text.
  const bytes = encoder.encode(JSON.stringify([op, input], (_key, v) => typeof v === "string" ? v.toWellFormed() : v));
  // Fresh linear memory isolates snapshots and releases high-water allocations.
  const wasm = new WebAssembly.Instance(module).exports as unknown as Core;
  const ptr = wasm.reserve(bytes.length);
  if (!ptr) throw new Error("Rust core input exceeds 16 MiB");
  new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
  const len = wasm.invoke();
  const output = JSON.parse(decoder.decode(new Uint8Array(wasm.memory.buffer, wasm.response(), len)));
  if (output.error) throw new Error(output.error);
  return output.value as T;
}

export interface Policy {
  workflow?: "adaptive" | "advisory";
  scheduling?: "critical" | "balanced";
  requireAcceptance?: boolean;
  maxTokens?: number;
  engineLimits?: Record<string, number>;
  requireReview?: boolean;
  strictScope?: boolean;
}
export const MAX_TASK_WEIGHT = 1_000_000;
export interface Assignment {
  risks?: string[];
  role?: "implement" | "research" | "review" | "synthesize";
  dependsOn?: string[];
  priority?: number;
  weight?: number;
}
export interface Pin {
  id: string;
  headSha: string;
  attempt: number;
}
export interface Plan {
  study?: {rounds:number;sourceCount:number;outputDir:string;hypothesisProvided:boolean;reviewers:number};
  risk: Risk;
  lessons?: {
    taskId: string;
    advice: string;
    count: number;
    references: string[];
    practices?: { summary: string; evidence: string }[];
  }[];
  start: string[];
  waves: string[][];
  criticalPath: string[];
  remainingPath: string[];
  remainingWeight: number;
  optimization?: { strategy: string; baselineMakespan: number; makespan: number; lowerBound: number };
  timeline?: {
    makespan: number;
    peakParallel: number;
    tasks: { id: string; start: number; end: number; active?: boolean }[];
  };
  usedTokens: number;
  warnings: string[];
  waiting: { id: string; reason: string }[];
  blocked: { id: string; reason: string }[];
  stale: { id: string; reason: string }[];
}

export interface Risk {
  level: "low" | "normal" | "high";
  reasons: string[];
  writers: number;
  unscopedWriters: number;
  requireAcceptance: boolean;
  strictScope: boolean;
  recommendation: string;
}
