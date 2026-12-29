import { useEffect, useState } from 'react'

import { GlassCard } from './components/liquid-glass/glass-card'

type Summary = {
  all: number
  working: number
  resting: number
  done: number
  failed: number
  phase: string
}

const EMPTY: Summary = { all: 0, working: 0, resting: 0, done: 0, failed: 0, phase: 'all' }

/** Panel counts arrive as numbers; anything else (missing, NaN, negative) reads as 0. */
function toCount(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/**
 * Compact worker overview: one upstream GlassCard holding the four live
 * counts. The panel page owns the data and pushes totals as a
 * 'worker-panel-summary' CustomEvent on document
 * (detail: { working, resting, done, failed }); until the first event the
 * card shows zeros. The native chips stay in the page as the no-JS /
 * no-WebGL2 fallback; on mount this island marks #glass-stage with
 * 'glass-ready' so the page CSS can suppress the duplicate summary.
 */
export function GlassOverview() {
  const [counts, setCounts] = useState<Summary>(EMPTY)

  useEffect(() => {
    const onSummary = (event: Event) => {
      const detail = (event as CustomEvent<Partial<Record<keyof Summary, unknown>>>).detail
      if (!detail || typeof detail !== 'object') return
      setCounts({
        all: toCount(detail.all),
        phase: String(detail.phase || 'all'),
        working: toCount(detail.working),
        resting: toCount(detail.resting),
        done: toCount(detail.done),
        failed: toCount(detail.failed),
      })
    }
    document.addEventListener('worker-panel-summary', onSummary)
    const stage = document.getElementById('glass-stage')
    stage?.classList.add('glass-ready')
    document.dispatchEvent(new Event('worker-panel-ready'))
    return () => {
      document.removeEventListener('worker-panel-summary', onSummary)
      stage?.classList.remove('glass-ready')
    }
  }, [])

  const stats: { key: Exclude<keyof Summary, 'phase'>; label: string; className: string }[] = [
    { key: 'all', label: '全部', className: 'lg-all' },
    { key: 'working', label: '工作中', className: 'lg-work' },
    { key: 'resting', label: '待命', className: 'lg-rest' },
    { key: 'failed', label: '需要处理', className: 'lg-fail' },
    { key: 'done', label: '已完工', className: 'lg-done' },
  ]

  return (
    <GlassCard role="group" aria-label="按任务状态筛选" tint={0.34} blur={2} optics={{ refraction: 1.35, bendDepth: 0.85, saturation: 1.6 }} className="lg-card">
      <div className="lg-grid">
        {stats.map((stat) => (
          <button type="button" className={`lg-stat ${stat.className}`} key={stat.key}
            data-phase={stat.key} aria-pressed={counts.phase === stat.key}>
            <span className="lg-num">{counts[stat.key]}</span>
            <span className="lg-label">
              <span className="lg-dot" aria-hidden="true" />
              {stat.label}
            </span>
          </button>
        ))}
      </div>
    </GlassCard>
  )
}
