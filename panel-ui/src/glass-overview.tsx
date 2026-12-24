import { useEffect, useState } from 'react'

import { GlassCard } from './components/liquid-glass/glass-card'

type Summary = {
  working: number
  resting: number
  done: number
  failed: number
}

const EMPTY: Summary = { working: 0, resting: 0, done: 0, failed: 0 }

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
    document.getElementById('glass-stage')?.classList.add('glass-ready')
  }, [])

  useEffect(() => {
    const onSummary = (event: Event) => {
      const detail = (event as CustomEvent<Partial<Record<keyof Summary, unknown>>>).detail
      if (!detail || typeof detail !== 'object') return
      setCounts({
        working: toCount(detail.working),
        resting: toCount(detail.resting),
        done: toCount(detail.done),
        failed: toCount(detail.failed),
      })
    }
    document.addEventListener('worker-panel-summary', onSummary)
    return () => document.removeEventListener('worker-panel-summary', onSummary)
  }, [])

  const stats: { key: keyof Summary; label: string; className: string }[] = [
    { key: 'working', label: '工作中', className: 'lg-work' },
    { key: 'resting', label: '待命', className: 'lg-rest' },
    { key: 'done', label: '已完工', className: 'lg-done' },
    { key: 'failed', label: '需要处理', className: 'lg-fail' },
  ]

  return (
    <GlassCard role="group" aria-label="工人概览" tint={0.34} blur={2} optics={{ refraction: 1.35, bendDepth: 0.85, saturation: 1.6 }} className="lg-card">
      <div className="lg-head">
        <span className="lg-title">工人概览</span>
      </div>
      <div className="lg-grid">
        {stats.map((stat) => (
          <div className={`lg-stat ${stat.className}`} key={stat.key}>
            <span className="lg-num">{counts[stat.key]}</span>
            <span className="lg-label">
              <span className="lg-dot" aria-hidden="true" />
              {stat.label}
            </span>
          </div>
        ))}
      </div>
    </GlassCard>
  )
}
