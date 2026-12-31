import type { ReactElement } from 'react'
import { createRoot } from 'react-dom/client'

import { GlassOverview } from './glass-overview'
import { GlassRuns } from './glass-runs'
import { GlassSettingsDialog } from './glass-settings-dialog'

/**
 * Island entries: mount the GlassCard overview into the panel page's
 * #glass-stage div, the glass run board into #glass-runs, and the glass
 * settings dialog into #glass-dialog. Each mount is independent: a missing
 * container (an older cached page) simply skips that enhancement and the
 * native panel stays as the fallback.
 */
function mount(id: string, render: () => ReactElement) {
  const stage = document.getElementById(id)
  if (!stage) return
  createRoot(stage).render(render())
}

function mountAll() {
  const workbench = document.querySelector<HTMLDialogElement>('#desk[open]')
  if (workbench) {
    workbench.addEventListener('close', mountAll, { once: true })
    return
  }
  mount('glass-stage', () => <GlassOverview />)
  mount('glass-runs', () => <GlassRuns />)
  mount('glass-dialog', () => <GlassSettingsDialog />)
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountAll, { once: true })
} else {
  mountAll()
}
