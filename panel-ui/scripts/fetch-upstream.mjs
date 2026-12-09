// Fetch the official Liquid Glass component files verbatim from the shadcn
// registries (card, button and dialog entries at
// https://liquidglass.onemorethink.dev/r/<item>.json) into
// src/components/liquid-glass/, plus the upstream MIT LICENSE. Run with
// `npm run fetch`. The registry entries carry the exact file contents;
// nothing here rewrites, reformats or patches them. The shared engine files
// appear in every entry identically; later entries simply rewrite the same
// bytes. Verify afterwards with `git diff` — a refresh must show upstream
// changes only.
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REGISTRY_URLS = [
  'https://liquidglass.onemorethink.dev/r/card.json',
  'https://liquidglass.onemorethink.dev/r/button.json',
  'https://liquidglass.onemorethink.dev/r/dialog.json',
]
const LICENSE_URL =
  'https://raw.githubusercontent.com/bilalgursen/liquid-glass/main/LICENSE'

const here = dirname(fileURLToPath(import.meta.url))
const panelUi = join(here, '..')
const targetDir = join(panelUi, 'src', 'components', 'liquid-glass')
const assetsDir = join(panelUi, '..', 'server', 'panel-assets')

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

mkdirSync(targetDir, { recursive: true })
mkdirSync(assetsDir, { recursive: true })

for (const registryUrl of REGISTRY_URLS) {
  const registryResponse = await fetch(registryUrl)
  if (!registryResponse.ok) {
    throw new Error(`registry fetch failed: ${registryResponse.status} ${registryUrl}`)
  }
  const registry = await registryResponse.json()
  if (!Array.isArray(registry.files) || registry.files.length === 0) {
    throw new Error(`registry response has no files: ${registryUrl}`)
  }
  for (const file of registry.files) {
    const prefix = 'src/components/liquid-glass/'
    if (!file.path?.startsWith(prefix)) {
      throw new Error(`unexpected registry path: ${file.path}`)
    }
    const name = file.path.slice(prefix.length)
    if (!name || name.includes('/')) {
      throw new Error(`unexpected registry file name: ${file.path}`)
    }
    if (typeof file.content !== 'string') {
      throw new Error(`registry file has no content: ${file.path}`)
    }
    writeFileSync(join(targetDir, name), file.content, 'utf8')
    console.log(`${name} sha256:${sha256(file.content)} (${registryUrl.split('/').pop()})`)
  }
}

const licenseResponse = await fetch(LICENSE_URL)
if (!licenseResponse.ok) {
  throw new Error(`license fetch failed: ${licenseResponse.status} ${LICENSE_URL}`)
}
const license = await licenseResponse.text()
writeFileSync(join(targetDir, 'LICENSE'), license, 'utf8')
writeFileSync(join(assetsDir, 'liquid-glass-LICENSE.txt'), license, 'utf8')
console.log(`LICENSE sha256:${sha256(license)}`)
console.log(`registries: ${REGISTRY_URLS.join(', ')}`)
