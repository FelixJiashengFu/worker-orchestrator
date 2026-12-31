import { createHash } from "node:crypto";
import { dirname, isAbsolute, join } from "node:path";
import { IS_WIN, STATE_HOME } from "../util.ts";
import { InboxError } from "../inbox-index.ts";
import { choose, fail, type Fields, uid } from "./common.ts";

const models = [
  {
    id: "qwen3-06b",
    label: "Qwen3 0.6B",
    source: "Qwen/Qwen3-0.6B-GGUF",
    version: "23749fefcc72300e3a2ad315e1317431b06b590a",
    file: "Qwen3-0.6B-Q8_0.gguf",
    size: 639446688,
    sha256: "9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031",
  },
  {
    id: "qwen3-4b",
    label: "Qwen3 4B Instruct",
    source: "unsloth/Qwen3-4B-Instruct-2507-GGUF",
    version: "a06e946bb6b655725eafa393f4a9745d460374c9",
    file: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
    size: 2497281120,
    sha256: "3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597",
  },
];
type Model = typeof models[number];
const folder = join(STATE_HOME, "models");
type Job = {
  model: Model;
  controller: AbortController;
  phase: string;
  bytes: number;
  child?: Deno.ChildProcess;
  done?: Promise<void>;
  ready?: { base: string; key: string; revision: number };
};
let running: Job | undefined;
let issue = "";
function executable() {
  const path = Deno.env.get("WO_LLAMA_SERVER") ||
    join(dirname(Deno.execPath()), "inference", IS_WIN ? "llama-server.exe" : "llama-server");
  try {
    if (isAbsolute(path) && Deno.statSync(path).isFile) return path;
  } catch { /* Inference is optional in the source-only distribution. */ }
  return "";
}
function existing(model: Model) {
  try {
    const s = Deno.lstatSync(join(folder, model.file));
    return s.isFile && s.size === model.size;
  } catch {
    return false;
  }
}
export function localStatus() {
  return {
    available: !!executable(),
    models: models.map((m) => ({ ...m, installed: existing(m) })),
    phase: running?.phase || "off",
    model: running?.model.id || "",
    bytes: running?.bytes || 0,
    issue,
  };
}
export function localRoute() {
  if (!running?.ready || running.controller.signal.aborted) return null;
  return { ...running.ready, model: running.model.id };
}
async function verify(job: Job, stream: ReadableStream<Uint8Array>, file?: Deno.FsFile) {
  const hash = createHash("sha256");
  job.bytes = 0;
  for await (const part of stream) {
    job.controller.signal.throwIfAborted();
    job.bytes += part.length;
    if (job.bytes > job.model.size) fail("模型文件长度不符，已中止。");
    hash.update(part);
    if (file) { for (let offset = 0; offset < part.length;) offset += await file.write(part.subarray(offset)); }
  }
  if (job.bytes !== job.model.size || hash.digest("hex") !== job.model.sha256) {
    fail("模型文件校验失败。请核对下载来源和存储空间，文件未加载。");
  }
}
async function prepare(job: Job) {
  const m = job.model;
  const path = join(folder, m.file);
  await Deno.mkdir(folder, { recursive: true, mode: 0o700 });
  try {
    const stat = await Deno.lstat(path);
    if (!stat.isFile || stat.size !== m.size) fail("本机已有同名文件，大小或类型不符。请先核对文件，未覆盖原始内容。");
    job.phase = "checking";
    const file = await Deno.open(path, { read: true });
    await verify(job, file.readable);
    return path;
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  if (job.phase !== "downloading") fail("请先下载所选模型。");
  const partial = await Deno.makeTempFile({ dir: folder, prefix: ".wo-download-", suffix: ".part" });
  try {
    const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(3600000)]);
    const response = await fetch("https://huggingface.co/" + m.source + "/resolve/" + m.version + "/" + m.file, {
      signal,
      credentials: "omit",
    });
    if (!response.ok || !response.body || !response.url.startsWith("https://")) {
      await response.body?.cancel();
      fail("无法下载模型。请检查 Hugging Face 连接或手动放置已校验的 GGUF 文件。");
    }
    {
      using file = await Deno.open(partial, { write: true, truncate: true });
      await verify(job, response.body, file);
      await file.sync();
    }
    job.controller.signal.throwIfAborted();
    // Do not replace another window's download or a user-owned file.
    try {
      await Deno.link(partial, path);
    } catch (e) {
      if (e instanceof Deno.errors.AlreadyExists) fail("同名文件已存在，请刷新并重新启动模型。");
      try {
        await Deno.lstat(path);
        fail("文件已存在，请检查。");
      } catch (err) {
        if (!(err instanceof Deno.errors.NotFound)) throw err;
      }
      await Deno.rename(partial, path);
    }
    return path;
  } finally {
    await Deno.remove(partial).catch(() => {});
  }
}
function freePort() {
  const server = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  try {
    return server.addr.port;
  } finally {
    server.close();
  }
}
async function launch(job: Job, binary: string) {
  const path = await prepare(job);
  const { signal } = job.controller;
  signal.throwIfAborted();
  job.phase = "starting";
  const port = freePort(), base = "http://127.0.0.1:" + port + "/v1";
  const key = uid() + uid();
  const env: Record<string, string> = { LLAMA_API_KEY: key };
  for (const name of ["HOME", "TMPDIR", "TEMP", "TMP", "SystemRoot", "USERPROFILE", "LOCALAPPDATA"]) {
    const value = Deno.env.get(name);
    if (value) env[name] = value;
  }
  if (Deno.build.os === "linux") env.LD_LIBRARY_PATH = dirname(binary);
  const child = job.child = new Deno.Command(binary, {
    args: [
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--offline",
      "--model",
      path,
      "--alias",
      job.model.id,
      "--ctx-size",
      "16384",
      "--parallel",
      "1",
      "--no-ui",
      "--no-slots",
      "--log-disable",
      "--reasoning",
      "off",
      "--cache-ram",
      "0",
      "--no-mmproj",
      "--no-context-shift",
      "--threads",
      String(Math.min(6, Math.max(1, navigator.hardwareConcurrency - 1))),
    ],
    cwd: dirname(binary),
    env,
    clearEnv: true,
    stdin: "null",
    stdout: "null",
    stderr: "null",
    windowsRawArguments: false,
  }).spawn();
  let exited = false;
  const done = child.status.then(() => {
    exited = true;
  });
  const until = Date.now() + 120000;
  try {
    while (!exited && !signal.aborted && Date.now() < until) {
      try {
        const r = await fetch(base + "/models", {
          headers: { Authorization: "Bearer " + key },
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
        });
        if (r.ok && (await r.json()).data?.some((item: { id: unknown }) => item.id === job.model.id)) break;
        if (!r.bodyUsed) await r.body?.cancel();
      } catch { /* The loopback endpoint only becomes ready after the model is loaded. */ }
      await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 250))]);
    }
    if (exited || signal.aborted || Date.now() >= until) fail("本机引擎未就绪，请检查系统版本和可用内存。");
    job.phase = "ready";
    job.ready = { base, key, revision: Date.now() };
    await done;
    if (!signal.aborted) fail("本机引擎意外退出，请重新启动。");
  } finally {
    job.ready = undefined;
    if (!exited) {
      try {
        child.kill("SIGKILL");
      } catch { /* Already exited. */ }
      await done;
    }
  }
}
export async function stopLocal() {
  const job = running;
  if (!job) return;
  job.phase = "stopping";
  job.controller.abort();
  if (job.child) {
    try {
      job.child.kill("SIGTERM");
    } catch { /* Already exited or platform only accepts SIGKILL. */ }
    const force = setTimeout(() => {
      try {
        job.child?.kill("SIGKILL");
      } catch { /* Already exited. */ }
    }, 2600);
    try {
      await job.done;
    } finally {
      clearTimeout(force);
    }
  } else await job.done;
}
export async function localAction(p: Fields, client: string) {
  if (client !== "panel") fail("请在独立窗口管理本机模型。", 403);
  const mode = choose(p.mode, ["status", "start", "download", "stop"] as const);
  if (mode === "status") return localStatus();
  if (mode === "stop") {
    await stopLocal();
    issue = "";
    return localStatus();
  }
  if (running) fail("已有本机模型任务，请先停止。", 409);
  const model = models.find((m) => m.id === p.id);
  if (!model || p.sha256 !== model.sha256) fail("请刷新后重新选择模型。");
  const binary = executable();
  if (!binary) fail("请使用带内置引擎的桌面包，或由本机管理员指定 llama-server。");
  if (mode === "start" && !existing(model)) fail("本机没有找到模型，请先下载。");
  const job: Job = {
    model,
    phase: mode === "start" ? "checking" : "downloading",
    bytes: 0,
    controller: new AbortController(),
  };
  running = job;
  issue = "";
  job.done = launch(job, binary).catch((e) => {
    if (!job.controller.signal.aborted) {
      issue = e instanceof InboxError
        ? e.message
        : job.phase === "downloading"
        ? "下载中断，请检查网络和可用空间后重试。"
        : "未能启动模型，请检查文件、可用内存和本机引擎。";
    }
  }).finally(() => {
    if (running === job) running = undefined;
  });
  return localStatus();
}
