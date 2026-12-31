// Started with a private pair of pipes by the native macOS window.
import { controlPage, ensurePanel, shutdownPanel } from "../server/panel.ts";
import { desktopEntry } from "../server/window.ts";
import { shutdown } from "../server/harness.ts";
import { workerDepth } from "../server/engines.ts";

async function main() {
  if (Deno.stdin.isTerminal() || Deno.stdout.isTerminal() || workerDepth()) throw new Error("请使用本机桌面启动器。");
  Deno.env.set("DS_WORKERS_HERDR_SOCKET", Deno.env.get("DS_WORKERS_HERDR_SOCKET") || "auto");
  Deno.env.set("DS_WORKERS_HERDR_CONTROL", "1");
  let stopping = false;
  async function close() {
    if (stopping) return;
    stopping = true;
    try {
      await shutdownPanel();
    } finally {
      await shutdown();
    }
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    try {
      Deno.addSignalListener(signal, () => void close().finally(() => Deno.exit(0)));
    } catch { /* Platform-specific. */ }
  }
  const info = await ensurePanel({ port: 0, open: false });
  if (!info || info.existed) throw new Error("无法启动独立面板。");
  console.log(desktopEntry(info.baseUrl, controlPage));
  try {
    await Deno.stdin.read(new Uint8Array(1));
  } finally {
    await close();
  }
}
if (import.meta.main) await main();
