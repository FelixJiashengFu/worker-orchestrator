// Offline checks for the built island assets. Run `npm run build` first,
// then `npm run verify`. Exits non-zero on the first failed check.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const panelUi = join(here, '..')
const assetsDir = join(panelUi, '..', 'server', 'panel-assets')
const jsPath = join(assetsDir, 'liquid-glass.js')
const bridgePath = join(assetsDir, 'mcp-app-bridge.js')
const cssPath = join(assetsDir, 'liquid-glass.css')
const licensePath = join(assetsDir, 'liquid-glass-LICENSE.txt')

let failures = 0
const check = (ok, label) => {
  console.log(`${ok ? 'ok' : 'FAIL'} ${label}`)
  if (!ok) failures++
}

for (const [path, label] of [
  [jsPath, 'server/panel-assets/liquid-glass.js exists'],
  [bridgePath, 'server/panel-assets/mcp-app-bridge.js exists'],
  ...['xterm-LICENSE.txt','xterm.css','xterm.js','rich-text.js','katex-LICENSE.txt','highlight-LICENSE.txt','mhchem-NOTICE.txt'].map(name => [join(assetsDir,name), name+' exists']),
  [cssPath, 'server/panel-assets/liquid-glass.css exists'],
  [licensePath, 'server/panel-assets/liquid-glass-LICENSE.txt exists'],
]) {
  check(existsSync(path) && statSync(path).size > 0, label)
}
if (failures > 0) process.exit(1)

const js = readFileSync(jsPath, 'utf8')
const css = readFileSync(cssPath, 'utf8')
const license = readFileSync(licensePath, 'utf8')

for (const needle of ['glass-stage', 'glass-ready', 'worker-panel-summary', 'worker-panel-snapshot', 'worker-settings-dialog', '更换模型和档位', '保存设置', '工作中', '待命', '已完工', '需要处理']) {
  check(js.includes(needle), `bundle contains ${needle}`)
}
for (const needle of ['data-phase', 'aria-pressed', 'worker-panel-ready', '没有匹配的任务', 'usageLabel']) {
  check(js.includes(needle), `paged panel contains ${needle}`)
}
const bridge = readFileSync(bridgePath, 'utf8')
check(bridge.includes('panel_request') && bridge.includes('ui/initialize'), 'bridge talks to the host and the server')
check(!bridge.includes('process.env'), 'bridge contains no process.env reference')
check(css.includes('#glass-stage'), 'css styles #glass-stage')
check(css.includes('--glass-card-tint'), 'css includes GlassCard fallback tint utility')
check(!js.includes('process.env'), 'bundle contains no process.env reference (vite define replaces it; the only remaining process. uses are ReactDOM typeof-guarded process.emit, inert in Chrome)')
check(license.includes('Bilal') && license.includes('MIT License'), 'license file retains upstream MIT text')
check(!js.includes('liquidglass.onemorethink.dev'), 'bundle has no runtime registry/network reference')
check(!css.includes('liquidglass.onemorethink.dev'), 'css has no runtime registry/network reference')
check(
  readFileSync(join(panelUi, 'src', 'components', 'liquid-glass', 'glass-card.tsx'), 'utf8').includes('MIT'),
  'upstream source header retains MIT attribution',
)

for (const name of ['dom-snapshot.ts', 'engine.ts', 'glass-card.tsx', 'glass-button.tsx', 'glass-dialog.tsx', 'glass-layer.tsx', 'LICENSE']) {
  check(
    existsSync(join(panelUi, 'src', 'components', 'liquid-glass', name)),
    `upstream source present: ${name}`,
  )
}

if (failures > 0) {
  console.error(`verify: ${failures} check(s) failed`)
  process.exit(1)
}
console.log('verify: all checks passed')
