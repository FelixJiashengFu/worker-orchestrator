import { search } from "./search.ts";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Buffer } from "node:buffer";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { InboxError } from "../inbox-index.ts";
import { choose, fail, type Fields, fields, number, scrub, string, uid } from "./common.ts";

// Resolve public navigation again for every document and subresource. The renderer has no user profile.
export function publicAddress(value: string) {
  const ip = value.toLowerCase();
  if (isIP(ip) === 6) return /^[23][0-9a-f]{3}:/.test(ip) && !/^2001:(db8|0|2|10|20):|^2002:/.test(ip);
  if (isIP(ip) !== 4) return false;
  const [a, b, c] = ip.split(".").map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 || a === 100 && b >= 64 && b <= 127 ||
    a === 172 && b >= 16 && b < 32 || a === 192 && (b === 168 || b === 0 || b === 88 && c === 99) ||
    a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) || a === 203 && b === 0 && c === 113);
}
export function webUrl(value: unknown) {
  const raw = string(value, "网页地址", 3000);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail("请填写完整的公开网页地址。");
  }
  const host = url.hostname.replace(/^\[|\]$|\.$/g, "").toLowerCase();
  const local = /\.(test|internal|local|localhost|localdomain|home|lan|invalid|onion)$/.test(host);
  if (
    url.protocol !== "https:" || url.username || url.password || url.port || local ||
    (isIP(host) ? !publicAddress(host) : !host.includes("."))
  ) fail("浏览器只打开标准端口的公开 HTTPS 网页。");
  return url;
}
export async function checkPublic(raw: string) {
  const target = webUrl(raw);
  const host = target.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return target;
  let addresses;
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    fail("找不到网页地址，请检查域名和网络。", 409);
  }
  if (!addresses.length || addresses.some((a) => !publicAddress(a.address))) fail("不允许读取内部网络。", 403);
  return target;
}
type Link = { title: string; url: string; rect?: number[] };
type Reader = {
  visit: (url: string) => Promise<void>;
  snapshot: () => Promise<{ text: string; title: string; links: Link[]; image: string; top: number; height: number }>;
  scroll: (delta: number) => Promise<void>;
  close: () => Promise<void>;
  pageUrl: () => string;
};
const sessions = new Map<
  string,
  {
    client: string;
    reader: Reader;
    until: number;
    stack: string[];
    index: number;
    locked: boolean;
    links: Link[];
    revision: number;
  }
>();
let launches = 0;
async function openReader(): Promise<Reader> {
  const bundled = fileURLToPath(new URL("../../desktop/reader/index.js", import.meta.url));
  const moduleName = "npm:playwright-core@1.66.1";
  let packaged = false;
  try {
    packaged = Deno.lstatSync(bundled).isFile;
  } catch { /* Source-only installation. */ }
  type RequestRoute = {
    request: () => { url: () => string; method: () => string; resourceType: () => string };
    abort: () => Promise<void>;
    continue: () => Promise<void>;
  };
  type Socket = { close: () => Promise<void> };
  try {
    const { chromium } = packaged ? createRequire(import.meta.url)(bundled) : await import(moduleName);
    const candidates = Deno.build.os === "windows"
      ? ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"].flatMap((k) => {
        const root = Deno.env.get(k);
        return root
          ? [root + "\\Google\\Chrome\\Application\\chrome.exe", root + "\\Microsoft\\Edge\\Application\\msedge.exe"]
          : [];
      })
      : Deno.build.os === "darwin"
      ? [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
      ]
      : [
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/usr/bin/microsoft-edge",
      ];
    const executablePath = Deno.env.get("WO_CHROMIUM_PATH") || candidates.find((p) => {
      try {
        return Deno.statSync(p).isFile;
      } catch {
        return false;
      }
    });
    const browser = await chromium.launch({
      channel: executablePath ? undefined : "chrome",
      executablePath,
      headless: true,
      chromiumSandbox: true,
      args: ["--disable-background-networking", "--disable-sync", "--no-first-run"],
      timeout: 20000,
    });
    try {
      const context = await browser.newContext({
        viewport: { width: 1180, height: 780 },
        locale: "zh-CN",
        colorScheme: "light",
        acceptDownloads: false,
        serviceWorkers: "block",
        javaScriptEnabled: false,
        permissions: [],
      });
      await context.routeWebSocket("**/*", (s: Socket) => s.close());
      await context.route("**/*", async (r: RequestRoute) => {
        const q = r.request();
        try {
          if (q.method() !== "GET" || !["document", "stylesheet", "image", "font"].includes(q.resourceType())) {
            return await r.abort();
          }
          await checkPublic(q.url());
          await r.continue();
        } catch {
          await r.abort().catch(() => {});
        }
      });
      const page = await context.newPage();
      return {
        visit: async (url) => {
          const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
          // Chromium returns null for a same-document fragment navigation.
          if ((!response && page.url() !== url) || response?.status() >= 400) {
            fail("网页返回 HTTP " + (response?.status() || "错误") + "，未能打开。", 409);
          }
          webUrl(page.url());
        },
        pageUrl: () => page.url(),
        scroll: async (delta) => {
          await page.mouse.wheel(0, delta);
          await page.waitForTimeout(160);
        },
        snapshot: async () => {
          const doc = await page.evaluate(() => {
            type PageText = {
              innerText: string;
              querySelectorAll(
                selector: string,
              ): ArrayLike<
                {
                  innerText: string;
                  href: string;
                  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number };
                }
              >;
            };
            const { document, scrollY } = globalThis as unknown as {
              scrollY: number;
              document: {
                title: string;
                body: PageText;
                querySelector(s: string): PageText | null;
                documentElement: { scrollHeight: number };
              };
            };
            const root = document.querySelector("article, main, [role=main]") || document.body;
            const links: Link[] = [];
            for (const link of Array.from(document.body.querySelectorAll("a[href]")).slice(0, 1200)) {
              const title = link.innerText.trim().replace(/\s+/g, " ").slice(0, 120);
              if (!title || !link.href.startsWith("https://")) continue;
              const { left, top, right, bottom } = link.getBoundingClientRect();
              const x = Math.max(0, left),
                y = Math.max(0, top),
                w = Math.min(right, 1180) - x,
                h = Math.min(bottom, 780) - y;
              const rect = w > 4 && h > 4 && w * h < 160000 ? [x / 11.8, y / 7.8, w / 11.8, h / 7.8] : undefined;
              if (!rect && links.some((l) => l.url === link.href)) continue;
              links.push({ title, url: link.href, rect });
            }
            links.sort((a, b) => Number(!!b.rect) - Number(!!a.rect));
            return {
              title: document.title,
              text: root.innerText.slice(0, 60000),
              links: links.slice(0, 80),
              top: Math.round(scrollY),
              height: document.documentElement.scrollHeight,
            };
          });
          const jpeg = await page.screenshot({ type: "jpeg", quality: 76, timeout: 9000 });
          return {
            title: scrub(doc.title, 240),
            text: scrub(doc.text, 32000),
            links: doc.links.flatMap((l: Link) => {
              try {
                return [{ title: scrub(l.title, 120), url: webUrl(l.url).href, rect: l.rect }];
              } catch {
                return [];
              }
            }),
            image: Buffer.from(jpeg).toString("base64"),
            top: doc.top,
            height: doc.height,
          };
        },
        close: async () => {
          await browser.close().catch(() => {});
        },
      };
    } catch (e) {
      await browser.close().catch(() => {});
      throw e;
    }
  } catch {
    fail(
      "未能启动隔离浏览器。请确认已安装 Chrome、Edge 或 Chromium，也可设置 WO_CHROMIUM_PATH。源码版首次启用需要加载 Playwright 驱动。",
      409,
    );
  }
}
async function expire() {
  for (const [id, s] of sessions) {
    if (s.until <= Date.now() && !s.locked) {
      sessions.delete(id);
      await s.reader.close();
    }
  }
}
let idleTimer: ReturnType<typeof setTimeout> | undefined;
function afterIdle() {
  clearTimeout(idleTimer);
  if (!sessions.size) return;
  idleTimer = setTimeout(() => {
    void expire().then(afterIdle);
  }, 30000);
  Deno.unrefTimer(idleTimer);
}
export async function closeReaders() {
  clearTimeout(idleTimer);
  const readers = [...sessions.values()];
  sessions.clear();
  await Promise.allSettled(readers.map((s) => s.reader.close()));
}
async function reader() {
  await expire();
  if (sessions.size + launches >= 3) fail("已达到浏览窗口上限，请先关闭一个。", 429);
  launches++;
  try {
    return await openReader();
  } finally {
    launches--;
  }
}
export async function webTool(name: string, args: Fields) {
  if (name === "search_web") return await search(fields(args, ["query"]).query);
  const raw = webUrl(fields(args, ["url"]).url).href;
  const url = await checkPublic(raw);
  const view = await reader();
  try {
    await view.visit(url.href);
    const data = await view.snapshot();
    return {
      title: data.title,
      url: view.pageUrl(),
      excerpt: data.text.slice(0, 7800),
      links: data.links.slice(0, 12),
    };
  } finally {
    await view.close();
  }
}
export async function browse(p: Fields, client: string) {
  if (client !== "panel") fail("请用独立窗口打开浏览器。", 403);
  const action = choose(p.mode, ["open", "back", "next", "reload", "scroll", "link", "close"] as const);
  const id = p.id === undefined ? uid() : string(p.id, "窗口标识", 80);
  let session = sessions.get(id);
  if (p.id !== undefined && !session || session && session.client !== client) fail("浏览窗口已关闭，请重新打开。", 404);
  const address = action === "open" ? webUrl(p.url).href : undefined;
  if (address) await checkPublic(address);
  const fresh = !session;
  if (!session) {
    if (!address) fail("请先打开网页。");
    session = {
      client,
      reader: await reader(),
      until: Date.now() + 600000,
      stack: [],
      index: -1,
      locked: false,
      links: [],
      revision: 0,
    };
    sessions.set(id, session);
  }
  if (session.locked || !fresh && session.revision !== p.revision) fail("网页正在更新，请稍后再操作。", 409);
  session.locked = true;
  const view = session.reader;
  try {
    if (action === "close") {
      sessions.delete(id);
      await view.close();
      afterIdle();
      return { closed: true };
    }
    if (action === "scroll") {
      await view.scroll(number(p.delta, 1500, 610, -1500));
    } else {
      const advance = action === "back" ? -1 : action === "next" ? 1 : 0;
      const target = address ||
        (action === "link" ? session.links[number(p.index, 80)]?.url : session.stack[session.index + advance]);
      if (!target) fail("没有可以打开的页面。");
      await view.visit((await checkPublic(target)).href);
      if (advance) session.index += advance;
      else if (action !== "reload") {
        session.stack.splice(session.index + 1);
        session.stack.push(view.pageUrl());
        if (session.stack.length > 60) session.stack.shift();
        session.index = session.stack.length - 1;
      }
    }
    const data = await view.snapshot();
    session.links = data.links;
    session.until = Date.now() + 600000;
    session.revision++;
    afterIdle();
    return {
      id,
      revision: session.revision,
      back: session.index > 0,
      next: session.index + 1 < session.stack.length,
      url: view.pageUrl(),
      ...data,
    };
  } catch (e) {
    if (fresh) {
      sessions.delete(id);
      await view.close();
    }
    if (e instanceof InboxError) throw e;
    fail("网页不可用或加载超时。请尝试其他公开页面。", 409);
  } finally {
    session.locked = false;
  }
}
