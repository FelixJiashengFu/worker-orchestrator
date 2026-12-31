// Open a local page either in a browser tab or in a window of its own: no tabs, no address bar.
// The standalone window is the "app mode" every Chromium browser has, so nothing is installed.
// Without such a browser the page opens as a normal tab.
import { cleanEnv, ensureDir, exists, findOnPath, HOME, join, log, STATE_HOME } from "./util.ts";

export type OpenIn = "window" | "browser";
const SIZE = "--window-size=1160,860";
const isOpenIn = (v: unknown): v is OpenIn => v === "window" || v === "browser";

const preferences = join(STATE_HOME, "preferences.json");

/** The user's choice. DS_WORKERS_PANEL_OPEN=window|browser wins over the one saved from the page. */
export function openIn(): OpenIn {
  const env = Deno.env.get("DS_WORKERS_PANEL_OPEN")?.trim().toLowerCase();
  if (isOpenIn(env)) return env;
  try {
    const saved = JSON.parse(Deno.readTextFileSync(preferences))?.openIn;
    if (isOpenIn(saved)) return saved;
  } catch { /* nothing saved yet */ }
  return "browser";
}

export function rememberOpenIn(value: unknown) {
  if (!isOpenIn(value)) throw new Error("请选择独立窗口或浏览器标签页。");
  ensureDir(STATE_HOME);
  const temp = `${preferences}.${crypto.randomUUID()}.tmp`;
  Deno.writeTextFileSync(temp, JSON.stringify({ openIn: value }), { mode: 0o600, createNew: true });
  Deno.renameSync(temp, preferences);
}

type Command = [string, string[]];

/** Exported for tests: how to open a standalone window on each system, or null when it cannot. */
export function windowCommand(
  url: string,
  os: string = Deno.build.os,
  found: (path: string) => boolean = exists,
  onPath: (name: string) => string | null = (name) => findOnPath("", name),
): Command | null {
  const app = "--app=" + url;
  if (os === "darwin") {
    for (const name of ["Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium", "Vivaldi"]) {
      for (const dir of ["/Applications", join(HOME, "Applications")]) {
        const path = `${dir}/${name}.app`;
        // -n passes the arguments on even when the browser is already running.
        if (found(path)) return ["open", ["-na", path, "--args", app, SIZE]];
      }
    }
    return null;
  }
  if (os === "windows") {
    for (const tail of ["Google\\Chrome\\Application\\chrome.exe", "Microsoft\\Edge\\Application\\msedge.exe",
      "BraveSoftware\\Brave-Browser\\Application\\brave.exe"]) {
      for (const root of ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"]) {
        const dir = Deno.env.get(root);
        if (dir && found(`${dir}\\${tail}`)) return [`${dir}\\${tail}`, [app, SIZE]];
      }
    }
    return null;
  }
  for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"]) {
    const path = onPath(name);
    if (path) return [path, [app, SIZE]];
  }
  return null;
}

let canWindow: boolean | undefined;
export const windowAvailable = () => canWindow ??= windowCommand("about:blank") !== null;

function spawn([cmd, args]: Command): boolean {
  try {
    const child = new Deno.Command(cmd, { args, env: cleanEnv(), clearEnv: true, stdout: "null", stderr: "null", stdin: "null" }).spawn();
    child.unref();
    return true;
  } catch (e) {
    log("could not open a page", cmd, String(e));
    return false;
  }
}

// A page address can carry the workbench's session key, and command lines are visible to other
// programs. Hand the browser a single-use address that redirects to the real one instead.
const visits = new Map<string, { target: string; expires: number }>();
function visit(base: string, target: string) {
  const now = Date.now();
  for (const [code, v] of visits) if (v.expires < now) visits.delete(code);
  const code = crypto.randomUUID();
  visits.set(code, { target, expires: now + 60_000 });
  return base + "open/" + code;
}

/** A single-use entry passed to our own desktop window over its private process pipe. */
export function desktopEntry(base:string,control:string) {
  return visit(base,"/?inbox=1&view=assistant&window=1"+control);
}

/** Serves /open/<code>, once. */
export function visitHandler(pathname: string): Response | null {
  if (!pathname.startsWith("/open/")) return null;
  const code = pathname.slice("/open/".length);
  const found = visits.get(code);
  visits.delete(code);
  return new Response(null, {
    status: 302,
    headers: { location: found && found.expires >= Date.now() ? found.target : "/", "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

/**
 * Open a page of the local server at `base` ("http://127.0.0.1:<port>/"). Returns how it opened,
 * or null when nothing could be started.
 */
export function openPage(base: string, path: string, how: OpenIn = openIn()): OpenIn | null {
  if (how === "window") {
    const [page, hash] = path.split("#");
    const target = "/" + page + (page.includes("?") ? "&" : "?") + "window=1" + (hash ? "#" + hash : "");
    const command = windowCommand(visit(base, target));
    if (command && spawn(command)) return "window";
  }
  const url = path.includes("#") ? visit(base, "/" + path) : base + path;
  const tab: Command = Deno.build.os === "windows"
    ? ["cmd", ["/c", "start", "", url]]
    : Deno.build.os === "darwin"
    ? ["open", [url]]
    : ["xdg-open", [url]];
  return spawn(tab) ? "browser" : null;
}
