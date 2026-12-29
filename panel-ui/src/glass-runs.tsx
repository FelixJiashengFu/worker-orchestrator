import { useEffect, useRef, useState } from 'react'

import { GlassCard } from './components/liquid-glass/glass-card'

/**
 * Glass run board: every run is one upstream GlassCard (WebGL2 refraction
 * over the panel's ambient gradient), and every task row inside it keeps
 * the native panel layout. The server-rendered page (server/panel.ts) owns
 * the data: it dispatches the full snapshot as a 'worker-panel-snapshot'
 * CustomEvent on document, and this island renders it. The native #runs
 * board stays in the page as the no-JS fallback; on the first snapshot this
 * island adds 'glass-runs-ready' to <body> and panel.css swaps the native
 * board for this one. The settings button dispatches
 * 'worker-settings-open'; panel.ts enriches it and the glass settings
 * dialog (glass-settings-dialog.tsx) answers.
 */

/** What happened and what to do about it, written by server/explain.ts. */
export type Advice = { what: string; next: string; act?: boolean; code?: string }

export type TaskSnapshot = {
  advice?: Advice
  canStop?: boolean
  canRetry?: boolean
  id: string
  title?: string
  phase?: string
  phaseLabel?: string
  now?: string
  lastText?: string
  error?: string
  attempts?: number
  elapsedMs?: number
  turns?: number
  tools?: number
  changed?: number
  engine?: string
  engineLabel?: string
  model?: string
  effort?: string
  sandbox?: string
  verify?: string
  outOfScope?: number
  nextSettings?: { model: string; effort: string; sandbox?: string } | null
}

export type RunSnapshot = {
  summary?: Advice
  canClean?: boolean
  stoppable?: number
  usageLabel?: string
  createdAt?: number
  id: string
  engineLabel?: string
  repo?: string
  landed?: boolean
  wallMs?: number
  workerMs?: number
  ratio?: number
  tasks?: TaskSnapshot[]
}

export type PanelSnapshotData = {
  runs?: RunSnapshot[]
  filtered?: boolean
}

function fmtMs(ms?: number): string {
  const s = Math.round((ms || 0) / 1000)
  if (s < 60) return s + ' 秒'
  const m = Math.floor(s / 60)
  if (m < 60) return m + ' 分' + (s % 60 ? ' ' + (s % 60) + ' 秒' : '')
  return Math.floor(m / 60) + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分' : '')
}

function fmtWhen(at?: number): string {
  if (!at) return ''
  const d = new Date(at)
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const gap = Math.round((day(new Date()) - day(d)) / 864e5)
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  return (gap === 0 ? '今天 ' : gap === 1 ? '昨天 ' : d.getMonth() + 1 + ' 月 ' + d.getDate() + ' 日 ') + time
}

function AdviceBox({ advice, className }: { advice?: Advice; className: string }) {
  if (!advice) return null
  return (
    <div className={className + (advice.act ? ' lg-act' : '')}>
      <b>{advice.what}</b>
      <span>{advice.next}</span>
    </div>
  )
}

function repoBase(repo?: string): string {
  const clean = String(repo || '').split(String.fromCharCode(92)).join('/').replace(/\/+$/, '')
  return clean.split('/').pop() || String(repo || '')
}

const PHASE_DOT: Record<string, string> = {
  working: '#4d6bfe',
  done: '#2fbf71',
  failed: '#f2555a',
  resting: '#6b7484',
}

function verifyLabel(verify?: string): string {
  if (verify === 'passed') return '检查通过'
  if (verify === 'failed') return '检查没通过'
  if (verify === 'skipped') return '没有运行检查'
  return ''
}

/** panel.ts owns the confirmation dialog and the request; the board only says what was pressed. */
function startAction(kind: 'stop' | 'retry' | 'clean', runId: string, taskId?: string) {
  document.dispatchEvent(new CustomEvent('worker-action', { detail: { kind, runId, taskId } }))
}

function TaskRow({ runId, task }: { runId: string; task: TaskSnapshot }) {
  const meta: string[] = []
  if (task.attempts) meta.push((task.attempts > 1 ? '第 ' + task.attempts + ' 次 · ' : '') + fmtMs(task.elapsedMs))
  if (task.turns) meta.push(task.turns + ' 步')
  if (task.tools) meta.push(task.tools + ' 次工具')
  if (task.changed) meta.push(task.changed + ' 文件')
  if (task.engineLabel || task.engine) meta.push(task.engineLabel || task.engine || '')
  if (task.model) meta.push(task.model)
  if (task.effort) meta.push('推理档位 ' + task.effort)
  if (task.sandbox && task.sandbox !== 'default') meta.push('沙箱' + (task.sandbox === 'on' ? '开' : '关'))
  const verify = verifyLabel(task.verify)
  const openSettings = () => {
    document.dispatchEvent(
      new CustomEvent('worker-settings-open', { detail: { runId, taskId: task.id } }),
    )
  }
  return (
    <div className="lg-task">
      <span
        className="lg-task-dot"
        style={{ background: PHASE_DOT[task.phase || ''] || PHASE_DOT.resting }}
        aria-hidden="true"
      />
      <div className="lg-task-main">
        <div className="lg-tline">
          <span className={'lg-pill lg-pill-' + (task.phase || 'resting')}>{task.phaseLabel || task.phase || ''}</span>
          <b>{task.id}</b>
          {task.title ? <span className="lg-ttitle">{task.title}</span> : null}
        </div>
        {task.now ? <div className="lg-tnow">{task.now}</div> : null}
        <AdviceBox advice={task.advice} className="lg-advice" />
        {task.lastText && !task.error ? <div className="lg-tlast">{task.lastText}</div> : null}
        {task.error ? <div className="lg-terr">原始信息：{task.error}</div> : null}
      </div>
      <div className="lg-task-meta">
        <span>
          {meta.join(' · ')}
          {verify ? ' ' + verify : ''}
          {task.outOfScope ? ' · ' + task.outOfScope + ' 越界文件' : ''}
        </span>
        {task.nextSettings ? (
          <span className="lg-next">下次启动：{task.nextSettings.model} · {task.nextSettings.effort}{task.nextSettings.sandbox ? ' · 沙箱' + (task.nextSettings.sandbox === 'on' ? '开' : task.nextSettings.sandbox === 'off' ? '关' : '跟随默认') : ''}</span>
        ) : null}
        <span className="lg-actions">
          {task.canRetry ? (
            <button type="button" className="retry" aria-label={'重试 ' + task.id} onClick={() => startAction('retry', runId, task.id)}>
              重试
            </button>
          ) : null}
          {task.canStop ? (
            <button type="button" className="stop" aria-label={'停止 ' + task.id} onClick={() => startAction('stop', runId, task.id)}>
              停止
            </button>
          ) : null}
          <button
            type="button"
            aria-label={task.id + ' 更换模型和档位'}
            onClick={openSettings}
          >
            更换模型和档位
          </button>
        </span>
      </div>
    </div>
  )
}

export function GlassRuns() {
  const [snap, setSnap] = useState<PanelSnapshotData | null>(null)
  const pausedRef = useRef(false)

  useEffect(() => {
    const onSnapshot = (event: Event) => {
      if (pausedRef.current) return
      const detail = (event as CustomEvent<PanelSnapshotData>).detail
      if (!detail || typeof detail !== 'object') return
      setSnap(detail)
    }
    const onDialogState = (event: Event) => {
      const detail = (event as CustomEvent<{ open?: boolean }>).detail
      pausedRef.current = Boolean(detail?.open)
      if (!pausedRef.current) document.dispatchEvent(new Event('worker-panel-ready'))
    }
    document.addEventListener('worker-panel-snapshot', onSnapshot)
    document.addEventListener('worker-settings-dialog-state', onDialogState)
    document.dispatchEvent(new Event('worker-panel-ready'))
    return () => {
      document.removeEventListener('worker-panel-snapshot', onSnapshot)
      document.removeEventListener('worker-settings-dialog-state', onDialogState)
    }
  }, [])

  useEffect(() => {
    if (!snap) return
    document.body.classList.add('glass-runs-ready')
    document.getElementById('runs')?.replaceChildren()
    return () => { document.body.classList.remove('glass-runs-ready') }
  }, [!!snap])

  if (!snap) return null
  const runs = snap.runs || []
  if (!runs.length && snap.filtered) {
    return (
      <GlassCard tint={0.62} blur={2.5} className="lg-run lg-empty">
        <div className="lg-empty-title">没有匹配的任务</div>
        试试其他关键词，或清除筛选查看本组全部任务。
      </GlassCard>
    )
  }
  if (runs.length === 0) {
    return (
      <GlassCard tint={0.62} blur={2.5} className="lg-run lg-empty">
        <div className="lg-empty-title">还没有工人开工</div>
        <div>回到助手的对话里，说清楚要做什么就行，例如：</div>
        <p className="lg-example">「派两个工人，一个修登录报错，一个补测试，做完复核再合并。」</p>
        <div>工人一开工，这里就会显示进展。</div>
      </GlassCard>
    )
  }
  return (
    <>
      {runs.map((run) => (
        <GlassCard
          key={run.id}
          data-run-id={run.id}
          tint={0.62}
          blur={2.5}
          optics={{ refraction: 1.25, bendDepth: 0.8, saturation: 1.5 }}
          className="lg-run"
        >
          <div className="lg-run-head">
            <span className="lg-run-id">{repoBase(run.repo)}</span>
            <span className="lg-repo">
              {fmtWhen(run.createdAt)} · {run.id}
            </span>
            <span className="lg-tag">{run.engineLabel || ''}</span>
            {run.landed ? <span className="lg-tag lg-tag-ok">已写回项目</span> : null}
            <span className="lg-rhs">
              用时 {fmtMs(run.wallMs)}
              {run.ratio && run.ratio > 1.05 ? ' · 一个一个做要 ' + fmtMs(run.workerMs) : ''}
            </span>
          </div>
          {run.usageLabel ? <div className="usage-label">{run.usageLabel}</div> : null}
          <div className="lg-status-row">
            <AdviceBox advice={run.summary} className="lg-summary" />
            {run.canClean ? (
              <button
                type="button"
                aria-label={'清理 ' + repoBase(run.repo) + ' ' + run.id}
                onClick={() => startAction('clean', run.id)}
              >
                清理
              </button>
            ) : (run.stoppable ?? 0) > 1 ? (
              <button type="button" className="stop" onClick={() => startAction('stop', run.id)}>
                全部停止（{run.stoppable}）
              </button>
            ) : null}
          </div>
          {(run.tasks || []).map((task) => (
            <TaskRow key={task.id} runId={run.id} task={task} />
          ))}
        </GlassCard>
      ))}
    </>
  )
}
