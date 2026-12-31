import { backup, clearBackup } from "./backup.ts";
import { search, searchEngines } from "./search.ts";
import { workerDepth } from "../engines.ts";
import { preferences, pulse, savePreferences } from "./settings.ts";
import { localAction, localStatus, stopLocal } from "./local.ts";
import { clearImports, transfer } from "./transfers.ts";
import { closePairing, pairing } from "./pairing.ts";
import { browse, closeReaders } from "./browser.ts";
import { choose, fail, fields } from "./common.ts";
import { listProviders, lockKeys, presets, providerAction } from "./providers.ts";
import { libraryAction, overview } from "./library.ts";
import { details, editThread, handleTool, listThreads, queuedDrafts, usage } from "./threads.ts";
import { previewConversation, reconcile, sendConversation, stopConversation, stopConversations } from "./chat.ts";
import { clearTools, connectorList, discover, previewTool, runTool } from "./tools.ts";

const actions = {
  exportArchive: ["project", "archived", "offset"],
  restorePreview: ["copy"],
  restoreConfirm: ["token"],
  savePreferences: ["id", "revision", "data"],
  pulse: [],
  dismissTool: ["message", "index", "project"],
  local: ["mode", "id", "sha256"],
  importPreview: ["title", "content"],
  importConfirm: ["token"],
  transcript: ["content"],
  artifactHistory: ["id", "revision"],
  device: ["mode", "sdp", "id"],
  search: ["query", "engine"],
  browse: ["mode", "url", "query", "id", "revision", "index", "delta"],
  home: [],
  providers: [],
  providerSave: ["data"],
  providerLock: ["id", "revision"],
  providerUnlock: ["id", "revision", "password"],
  providerDelete: ["id", "revision"],
  providerProbe: ["id", "revision"],
  libraryList: ["kind", "offset", "query"],
  libraryGet: ["kind", "id"],
  librarySave: ["kind", "data", "id", "revision"],
  libraryDelete: ["kind", "id", "revision"],
  routineNext: ["kind", "id", "revision"],
  tools: [],
  discover: ["id"],
  toolPreview: ["name", "args", "project", "message", "index"],
  toolConfirm: ["token"],
  chats: ["query", "project", "folder", "offset", "filter", "limit"],
  chat: ["id", "before"],
  editChat: ["id", "patch", "project", "revision"],
  deleteChat: ["id", "revision", "confirm"],
  image: ["message"],
  fork: ["id", "message", "revision", "exclude"],
  starMessage: ["id", "message", "saved"],
  draft: ["id", "text", "expected"],
  queued: ["id", "text", "remove"],
  read: ["id"],
  preview: ["data"],
  send: ["token"],
  stop: ["id", "revision"],
  usage: ["days"],
} as const;

export async function assistant(input: unknown, client: string): Promise<unknown> {
  if (workerDepth() || !["panel", "embedded"].includes(client)) fail("请在受信任的主控窗口中使用助手。", 403);
  const { action: raw, ...rest } = fields(input);
  const action = choose(raw, Object.keys(actions)) as keyof typeof actions;
  const p = fields(rest, [...actions[action]]);
  if (
    client === "embedded" &&
    (action.startsWith("provider") && action !== "providers" ||
      ["discover", "toolConfirm", "toolPreview", "savePreferences", "dismissTool"].includes(action))
  ) {
    fail("请在独立窗口中管理模型密钥和工具授权。", 403);
  }
  switch (action) {
    case "exportArchive":
    case "restorePreview":
    case "restoreConfirm":
      return backup(action, p, client);
    case "queued":
      return queuedDrafts(p);
    case "pulse":
      reconcile();
      return pulse();
    case "savePreferences":
      return savePreferences(p);
    case "dismissTool":
      return handleTool(p.message, p.index, p.project, "dismissed");
    case "local":
      return await localAction(p, client);
    case "transcript":
    case "importPreview":
    case "importConfirm":
      return transfer(action, p, client);
    case "artifactHistory":
      return libraryAction(action, { ...p, kind: "artifact" });
    case "device":
      return pairing(p, client);
    case "search":
      return await search(p.query, p.engine);
    case "browse":
      return await browse(p, client);
    case "home":
      reconcile();
      return {
        preferences: preferences(),
        providers: listProviders(),
        ...overview(),
        searchEngines: searchEngines(),
        presets,
        standalone: client === "panel",
        local: client === "panel" ? localStatus() : null,
      };
    case "providers":
      return { providers: listProviders(), presets };
    case "providerSave":
    case "providerDelete":
    case "providerProbe":
    case "providerUnlock":
    case "providerLock":
      return await providerAction(action, p);
    case "libraryList":
    case "libraryGet":
    case "librarySave":
    case "libraryDelete":
    case "routineNext":
      return libraryAction(action, p);
    case "tools":
      return connectorList();
    case "discover":
      return await discover(p.id);
    case "toolPreview":
      return previewTool(p, client);
    case "toolConfirm":
      return await runTool(p.token, client);
    case "chats":
      reconcile();
      return listThreads(p);
    case "chat":
      reconcile();
      return details(p.id, p.before);
    case "editChat":
    case "deleteChat":
    case "draft":
    case "starMessage":
    case "read":
    case "fork":
    case "image":
      return editThread(action, p);
    case "preview":
      return previewConversation(p.data, client);
    case "send":
      return sendConversation(p.token, client);
    case "stop":
      return stopConversation(p.id, p.revision);
    case "usage":
      return usage(p.days);
  }
}
export async function stopAssistant() {
  clearImports();
  clearBackup();
  await closePairing();
  await closeReaders();
  await stopConversations();
  await stopLocal();
  clearTools();
  lockKeys();
}
