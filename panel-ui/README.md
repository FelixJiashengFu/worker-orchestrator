# Worker panel development

[中文使用指南](../docs/reference.md#工人面板) · [Worker Orchestrator](../README.en.md#worker-panel) · [0.11.0 panel screenshot](../docs/images/acceptance-panel.png)

The panel shows local runs, worker settings and evidence for the selected integration commit. Deno serves the page and the checked-in browser assets. Node is needed for frontend builds and the Playwright tests. End users run the checked-in assets offline.

## Assistant, projects and mobile

Edit the plain browser modules under [server/inbox](../server/inbox/) and the phone client under [server/mobile](../server/mobile/). The assistant is mounted inside the same trusted panel as the worker inbox. Direct channel actions use [the assistant router](../server/assistant/core.ts). For project context, start with [project-context.ts](../server/project-context.ts).

The Vite build also bundles the [offline equation and code renderer](src/rich-text.ts). KaTeX produces MathML, with mhchem for chemical formulae. A separate [copy step](scripts/terminal.mjs) ships xterm.js for the optional local terminal observer. The observer loads only in a standalone window. Keep the upstream licenses alongside the resulting files.

To exercise both modes, run the following from the repository root with Chrome installed. These tests create isolated storage, a temporary Git repository and a model fixture on loopback. The video path uses a generated canvas.

```sh
npm ci --prefix test/browser --ignore-scripts
export NODE_PATH="$PWD/test/browser/node_modules" WO_A11Y=1
deno task test:assistant-ui
deno task test:inbox-ui
```

Set `WO_OCR=1` when an OCR engine is available. Pass an optional directory argument to either command for screenshots. Never commit test data directories or control URLs.

## Where to make a change

The panel header links to the [research workbench](../docs/research.en.md). Its [HTML, CSS and browser modules](../server/studio/) are served directly, so editing them requires no React rebuild. [The loopback handler](../server/studio.ts) exposes offline preview and paired analysis. Launching a study and controlling math sessions require the private URL from `deno task studio` or the `research` tool with action `studio`. Keep its fragment out of screenshots and logs.

| Area | Source | Responsibility |
|---|---|---|
| Run data | [server/harness.ts](../server/harness.ts) | `panelSnapshot` groups uncleared runs in sets of eight, active first. [History](../server/history.ts) indexes small headers and reads current run data on demand. |
| Page and workflow | [server/panel.ts](../server/panel.ts) | The page and embedded app request bounded pages via `POST /api/status`. The original `GET` still returns eight full runs. Polling slows down on idle, hidden and disconnected pages. |
| Worker overview | [glass-overview.tsx](src/glass-overview.tsx) | Renders counts in `#glass-stage` from `worker-panel-summary`. |
| Run list | [glass-runs.tsx](src/glass-runs.tsx) | Renders a card per run in `#glass-runs` from `worker-panel-snapshot`. |
| Task settings | [glass-settings-dialog.tsx](src/glass-settings-dialog.tsx) | Renders `#glass-dialog` and saves model, effort and sandbox choices for the next attempt. |

### Review and acceptance

[Panel queries](../server/panel-query.ts) accept zero-based `group` and `index`, an optional `phase`, a search string of up to 128 characters, and an optional run ID in `focus`. The page includes at most 24 matching task rows across the group. Run summaries, token coverage, stop counts and unlanded task IDs always cover the whole run. The server matches displayed fields only. When a host asks to focus a run, the page clears filters and requests the group and page containing that run.

The native `#workflow` section remains visible with or without the React components. It stays hidden if no run contains workflow data. The selector (`#flow-picker`) keeps the selected run across refreshes while that run remains in the snapshot.

- `#flow-metrics` shows the retry rate, verified recoveries, total queue time and slowest worker. An em dash indicates a missing measurement.
- `#flow-gates` shows the audit, CI and runtime results for runs that require final acceptance. `#flow-state` distinguishes conflicts, failed integration checks, stale evidence, pending work and applied changes.
- `#flow-guidance` identifies the integration commit and relevant risk signals. Use [the acceptance tool](../docs/workflow.en.md) for the full decision. Selecting a run on the page never starts an audit or a check.

### Settings and fallback

The [entry point](src/main.tsx) mounts each React component independently. The overview adds `glass-ready` to `#glass-stage`. The run list adds `glass-runs-ready` to the body after the first snapshot. If the bundle fails to load, the native controls remain available.

1. A task button emits `worker-settings-open` with the run and task IDs.
2. The page looks up the current settings, pending settings and allowed values, then emits `worker-settings-dialog`.
3. The dialog sends `PUT /api/runs/{runId}/tasks/{taskId}/settings` and triggers `worker-panel-refresh` on success. Saving leaves the current attempt running. The new values apply on the next start or retry.

## Build and verify

Run these commands in `panel-ui/`. To check the committed assets without rebuilding, run only `npm run verify`.

```sh
npm ci
npm run typecheck
npm run build
npm run verify
```

Vite bundles React 19 and the components into [liquid-glass.js](../server/panel-assets/liquid-glass.js). Tailwind v4 compiles [glass.css](src/glass.css) into [liquid-glass.css](../server/panel-assets/liquid-glass.css). Deno serves both under `/assets/`. The page needs no CDN or runtime Tailwind installation.

Keep both the theme and utilities imports in `glass.css`. The theme supplies the spacing scale used by the dialog. Without it, spacing utilities disappear and the dialog can open in the top-left corner. The stylesheet omits preflight to preserve the native page styles.

For a manual check, open a panel with an existing run, switch runs, and verify that the selection survives a refresh. Check the native page again with the JS bundle blocked. The [offline screenshot](../docs/images/acceptance-panel.png) shows a test fixture with one retried task and three passing checks.

## Upstream code and license

The [Liquid Glass source directory](src/components/liquid-glass/) contains six files from the [card](https://liquidglass.onemorethink.dev/r/card.json), [button](https://liquidglass.onemorethink.dev/r/button.json) and [dialog](https://liquidglass.onemorethink.dev/r/dialog.json) registries. The shared files are `dom-snapshot.ts`, `engine.ts` and `glass-layer.tsx`. The components are `glass-card.tsx`, `glass-button.tsx` and `glass-dialog.tsx`. The [manifest](package.json) pins `@ui-sdk/core` and `@ui-sdk/react` to `0.1.0-beta.13`.

Keep the upstream files unchanged. Customize through props, `className` and CSS variables. For an intentional upstream refresh, `npm run fetch` downloads and replaces the six files and the license. Review `git diff`, rebuild and verify the assets.

MIT License, copyright © 2026 Bilal Abdullah Gürşen. Retain the [source license](src/components/liquid-glass/LICENSE), the [distributed license](../server/panel-assets/liquid-glass-LICENSE.txt) and the attribution banner in the bundle.

## 嵌在宿主里的面板

`src/mcp-app-bridge.ts` 用官方的 `@modelcontextprotocol/ext-apps` 连接宿主，构建为 `server/panel-assets/mcp-app-bridge.js`。页面仍由 `server/panel.ts` 提供，所有请求都经过 `window.panelRequest`。在网页里它就是 `fetch`，嵌入时改为调用服务的 `panel_request` 工具。改动页面时不要直接使用 `fetch`、表单提交或本地存储，宿主的沙箱不允许这些操作。
