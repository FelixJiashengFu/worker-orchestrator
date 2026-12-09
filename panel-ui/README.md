# panel-ui — Liquid Glass island for the worker panel

Isolated build-time React 19 island that renders the official Liquid Glass
UI over the whole worker panel: the `GlassCard` overview, one `GlassCard`
per worker run, `GlassButton` settings buttons on every task row, and the
`GlassDialog` settings pane. Only this folder is the source/build package;
the built browser assets are checked in under `server/panel-assets/` and
need no runtime Node dependencies, CDN or network.

## Upstream provenance (verbatim)

The six files in `src/components/liquid-glass/` are copied byte for byte
from the official shadcn registry entries
<https://liquidglass.onemorethink.dev/r/card.json>,
<https://liquidglass.onemorethink.dev/r/button.json> and
<https://liquidglass.onemorethink.dev/r/dialog.json>
(`dom-snapshot.ts`, `engine.ts`, `glass-card.tsx`, `glass-button.tsx`,
`glass-dialog.tsx`, `glass-layer.tsx`; the shared engine files are
identical in every entry). `GlassButton`/`GlassDialog` behaviour comes
from UI SDK, pinned exactly as the registry entries specify
(`@ui-sdk/core` + `@ui-sdk/react` `0.1.0-beta.13`) in `package.json`.
Do not edit the upstream files: customise the glass only through component
props, `className` and CSS variables, per the kit's rules. Refresh with:

```bash
npm run fetch   # rewrites the six files + LICENSE from the registries/GitHub
git diff        # expect upstream changes only
```

MIT License, Copyright (c) 2026 Bilal Abdullah Gürşen — see
`src/components/liquid-glass/LICENSE` (source) and
`server/panel-assets/liquid-glass-LICENSE.txt` (shipped with the assets).
The bundle also carries an attribution banner.

## Build (reproducible, clean install)

Dependencies are pinned exactly in `package.json`; `package-lock.json` is
checked in. From a clean checkout:

```bash
npm ci
npm run build   # vite IIFE -> ../server/panel-assets/liquid-glass.js
                # tailwindcss -> ../server/panel-assets/liquid-glass.css
npm run typecheck
npm run verify
```

`node_modules/` is gitignored and never tracked. The Vite library build is
a standalone IIFE (React 19 included); Tailwind v4 precompiles the utility
classes the upstream components use plus the island styles in
`src/glass.css`, so the page needs no Tailwind runtime. `glass.css`
imports `tailwindcss/theme` as well as `tailwindcss/utilities`: the theme
layer provides the spacing scale, and with utilities alone every
spacing-derived utility (`inset-0`, `h-8`, `gap-*`, `px-*`) is silently
dropped — the dialog pane then sits in the top-left corner instead of the
middle of the screen. No preflight is imported, so page styles are
untouched.

## Page contract

The panel page provides the mount point and the asset routes:

- `<div id="glass-stage"></div>` where the overview should appear,
  `<div id="glass-runs"></div>` for the glass run board and
  `<div id="glass-dialog"></div>` for the glass settings dialog.
- `GET /assets/liquid-glass.js` and `GET /assets/liquid-glass.css` serving
  the two checked-in files from `server/panel-assets/`.
- Live counts: the page dispatches
  `document.dispatchEvent(new CustomEvent('worker-panel-summary', { detail: { working, resting, done, failed } }))`;
  the island re-renders the single `GlassCard` (labels 工作中 / 待命 /
  已完工 / 异常) and starts at zeros before the first event.
  The page also dispatches `worker-panel-snapshot` with the full status
  snapshot; the glass board renders one `GlassCard` per run and dispatches
  `worker-settings-open` from its `GlassButton`s, which the page enriches
  (current/next values + model and effort options) into
  `worker-settings-dialog` for the glass dialog; saving there PUTs to the
  same settings endpoint as the native dialog and fires
  `worker-panel-refresh`.
- On mount the island adds the `glass-ready` class to `#glass-stage` so
  page CSS can suppress the duplicate native summary, and
  `glass-runs-ready` to `<body>` on the first snapshot so page CSS swaps
  the native board/dialog for the glass ones. Without the containers (or
  without this script) the native UI stays as fallback.
