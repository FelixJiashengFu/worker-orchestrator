// Standalone launcher for the local worker panel (调度与工人).
// Run: deno run -A --no-config scripts/panel.ts [--window | --browser | --no-open]
// Starts a panel server owned by this process on an ephemeral port, then opens the page with its
// session key in a window or browser tab. It saves no settings, starts no workers and calls no models.

import { controlPage, ensurePanel, shutdownPanel } from "../server/panel.ts";
import { type OpenIn, openIn, openPage } from "../server/window.ts";
import { shutdown } from "../server/harness.ts";

export type OpenChoice = "preference" | OpenIn | "none";

export interface PanelOptions {
  help: boolean;
  open: OpenChoice;
  bot?: boolean;
  inbox?: boolean;
  projects?: boolean;
  herdr?: boolean;
  control?: boolean;
  assistant?: boolean;
}

export const HELP = `独立打开工人面板（调度与工人）：不需要有任务在运行，也不影响其他进程里的任务。

用法：deno run -A --no-config scripts/panel.ts [选项]

选项
  --assistant  进入独立助手，直接使用模型、项目与工具
  --herdr     连接当前用户已运行的本地 herdr-core
  --herdr-control  允许预览并确认启动本地助手及向受管终端发消息
  --inbox     打开会话中心，管理收件箱和多人讨论
  --projects  打开项目目录，管理对话、指令和知识
  --bot       打开后直接进入会话 Bot
  --window    在独立窗口中打开（没有可用窗口时退回浏览器）
  --browser   在默认浏览器中打开
  --no-open   只启动面板并打印地址，不打开窗口或浏览器（供自动化测试）
  -h, --help  显示这段帮助

默认按面板里保存的打开方式打开（没有保存时用浏览器）。
启动时不会派工、调用模型或修改设置。请保持终端开着，按 Ctrl+C 结束。`;

export function parseArgs(args: string[]): PanelOptions {
  let help = false, bot = false, inbox = false, herdr = false, control = false;
  let open: OpenChoice = "preference";
  let assistant = false, projects = false;
  for (const arg of args) {
    if (arg === "--projects") {
      projects = inbox = true;
      continue;
    }
    if (arg === "--assistant") { assistant = inbox = true; continue; }
    if (arg === "--herdr-control") {
      control = herdr = true;
      continue;
    }
    if (arg === "--herdr") {
      herdr = true;
      continue;
    }
    if (arg === "--inbox") {
      inbox = true;
      continue;
    }
    if (arg === "--bot") {
      bot = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--window" || arg === "--browser" || arg === "--no-open") {
      const choice: OpenChoice = arg === "--window" ? "window" : arg === "--browser" ? "browser" : "none";
      if (open !== "preference" && open !== choice) {
        throw new Error("Choose only one of --window, --browser, or --no-open. Run with --help to see the options.");
      }
      open = choice;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}. Run with --help to see the options.`);
    }
    throw new Error(`Unexpected argument: ${arg}. Run with --help to see the options.`);
  }
  if (bot && inbox) throw new Error("请选择 --inbox 或 --bot 其中一个入口。");
  if (assistant && projects) throw new Error("请选择助手或项目作为首页。");
  return {
    help,
    open,
    ...(inbox ? { inbox } : {}),
    ...(projects ? { projects } : {}),
    ...(bot ? { bot } : {}),
    ...(herdr ? { herdr } : {}),
    ...(control ? { control } : {}),
    ...(assistant ? {assistant} : {}),
  };
}

/** How this launch opens the page: explicit flag, else the saved preference; null for --no-open. */
export function openChoice(options: PanelOptions, saved?: OpenIn): OpenIn | null {
  if (options.open === "none") return null;
  if (options.open !== "preference") return options.open;
  if(options.assistant || options.projects) return saved ?? "window";
  return saved ?? openIn();
}

function openedText(options: PanelOptions, opened: OpenIn | null): string {
  if (options.open === "none") return "未自动打开（--no-open）。";
  if (opened === "window") return "已在独立窗口打开。";
  if (opened === "browser") return "已在浏览器里打开。";
  return "请复制上面的地址，在浏览器里打开。";
}

async function main() {
  const options = parseArgs(Deno.args);
  if (options.help) {
    console.log(HELP);
    return;
  }

  if (options.herdr && !Deno.env.get("DS_WORKERS_HERDR_SOCKET")) Deno.env.set("DS_WORKERS_HERDR_SOCKET", "auto");
  if (options.control) Deno.env.set("DS_WORKERS_HERDR_CONTROL", "1");
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await shutdownPanel();
    } catch { /* already closed */ }
    try {
      await shutdown();
    } catch { /* best effort */ }
    Deno.exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) {
    try {
      Deno.addSignalListener(signal, () => {
        void stop();
      });
    } catch { /* signal not supported on this OS */ }
  }

  const info = await ensurePanel({ port: 0, open: false });
  if (!info) throw new Error("The worker panel could not start.");
  const page = options.assistant ? "?inbox=1&view=assistant" : options.projects ? "?inbox=1&view=projects" : options.inbox ? "?inbox=1" : options.bot ? "?bot=1" : "";
  const how = openChoice(options);
  let opened: OpenIn | null = null;
  if (how) {
    try {
      opened = openPage(info.baseUrl, page + controlPage, how);
    } catch { /* keep serving so the printed address still works */ }
  }
  console.log("工人面板已启动  " + info.baseUrl + page);
  console.log(openedText(options, opened));
  console.log("请保持终端开着。按 Ctrl+C 关闭服务也会中断在此面板重试的任务。");
}

if (import.meta.main) {
  try {
    await main();
  } catch (e) {
    console.error((e as Error).message ?? String(e));
    Deno.exitCode = 1;
  }
}
