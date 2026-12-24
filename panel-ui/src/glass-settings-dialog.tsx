import { useEffect, useRef, useState } from 'react'

import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
  createDialogController,
} from './components/liquid-glass/glass-dialog'

/**
 * Glass settings dialog: the upstream GlassDialog pane (WebGL2 frosted
 * glass over the dimmed page) holding the worker model/effort form. The
 * glass "更换模型和档位" buttons dispatch 'worker-settings-open'; panel.ts
 * (the model/effort/sandbox form lives here)
 * enriches that event with the task's current/next values plus the model
 * and effort options, and re-dispatches it as 'worker-settings-dialog'
 * with the editor payload this component listens for. Saving PUTs to the
 * same loopback endpoint the native dialog uses; on failure the pane
 * reopens with the error and the typed values kept. The native <dialog>
 * in panel.ts stays as the no-JS fallback and is never opened while this
 * island is mounted (its buttons are only rendered in the native board,
 * which panel.css hides once the glass board is ready).
 */

type EditorPayload = {
  runId: string
  taskId: string
  title: string
  model: string
  effort: string
  sandbox?: string
  modelOptions: string[]
  effortOptions: string[]
}

/** Set by the panel page: fetch in a browser, a call through the host when embedded. */
type PanelWindow = Window & {
  panelRequest: (path: string, options: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>
}

const SANDBOX_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'default', label: '跟随默认' },
  { value: 'on', label: '开启（只能改自己的工作区）' },
  { value: 'off', label: '关闭（可以运行任何命令）' },
]

function dispatchDialogState(open: boolean) {
  document.dispatchEvent(
    new CustomEvent('worker-settings-dialog-state', { detail: { open } }),
  )
}

export function GlassSettingsDialog() {
  const [controller] = useState(() => createDialogController())
  const [editor, setEditor] = useState<EditorPayload | null>(null)
  const [model, setModel] = useState('')
  const [effort, setEffort] = useState('')
  const [sandbox, setSandbox] = useState('default')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const editorRef = useRef<EditorPayload | null>(null)
  const modelRef = useRef('')
  const effortRef = useRef('')
  const sandboxRef = useRef('default')
  const busyRef = useRef(false)

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<EditorPayload>).detail
      if (!detail || typeof detail !== 'object' || busyRef.current) return
      busyRef.current = true
      editorRef.current = detail
      modelRef.current = detail.model
      effortRef.current = detail.effort
      sandboxRef.current = detail.sandbox || 'default'
      setEditor(detail)
      setModel(detail.model)
      setEffort(detail.effort)
      setSandbox(detail.sandbox || 'default')
      setError('')
      setSaving(false)
      void (async () => {
        try {
          for (;;) {
            dispatchDialogState(true)
            const result = await controller.open()
            dispatchDialogState(false)
            if (result.returnValue !== 'save') break
            const ed = editorRef.current
            if (!ed) break
            const chosenModel = modelRef.current.trim()
            const chosenEffort = effortRef.current
            if (!chosenModel || !chosenEffort) {
              setError('请输入模型，并选择有效的推理档位。')
              continue
            }
            setSaving(true)
            try {
              const url =
                '/api/runs/' +
                encodeURIComponent(ed.runId) +
                '/tasks/' +
                encodeURIComponent(ed.taskId) +
                '/settings'
              const reply = await (window as unknown as PanelWindow).panelRequest(url, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: chosenModel, effort: chosenEffort, sandbox: sandboxRef.current }),
              })
              const body = (await reply.json().catch(() => ({}))) as { error?: string }
              if (!reply.ok) {
                setError(body.error || '保存失败，请重试。')
                setSaving(false)
                continue
              }
              setSaving(false)
              document.dispatchEvent(new CustomEvent('worker-panel-refresh'))
              break
            } catch {
              setError('没有保存成功，面板可能断开了。等上方显示已连接后再试一次。')
              setSaving(false)
              continue
            }
          }
        } finally {
          busyRef.current = false
          dispatchDialogState(false)
        }
      })()
    }
    document.addEventListener('worker-settings-dialog', onOpen)
    return () => document.removeEventListener('worker-settings-dialog', onOpen)
  }, [controller])

  return (
    <GlassDialog controller={controller}>
      <GlassDialogContent>
        {editor ? (
          <>
            <GlassDialogTitle>{editor.title}</GlassDialogTitle>
            <GlassDialogDescription>正在跑的这一次不受影响，下次启动或重试时生效。</GlassDialogDescription>
            <form
              onSubmit={(event) => {
                event.preventDefault()
              }}
            >
              <div className="lg-dialog-field">
                <label htmlFor="glass-settings-model">模型</label>
                <input
                  id="glass-settings-model"
                  className="lg-dialog-input"
                  list="glass-worker-models"
                  maxLength={128}
                  required
                  value={model}
                  onChange={(event) => {
                    setModel(event.target.value)
                    modelRef.current = event.target.value
                  }}
                />
                <datalist id="glass-worker-models">
                  {editor.modelOptions.map((option) => (
                    <option key={option} value={option} />
                  ))}
                </datalist>
              </div>
              <div className="lg-dialog-field">
                <label htmlFor="glass-settings-effort">推理档位</label>
                <select
                  id="glass-settings-effort"
                  className="lg-dialog-input"
                  required
                  value={effort}
                  onChange={(event) => {
                    setEffort(event.target.value)
                    effortRef.current = event.target.value
                  }}
                >
                  {editor.effortOptions.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </div>
              <div className="lg-dialog-field">
                <label htmlFor="glass-settings-sandbox">沙箱</label>
                <select
                  id="glass-settings-sandbox"
                  className="lg-dialog-input"
                  value={sandbox}
                  onChange={(event) => {
                    setSandbox(event.target.value)
                    sandboxRef.current = event.target.value
                  }}
                >
                  {SANDBOX_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              {error ? (
                <p className="lg-dialog-error" role="alert">
                  {error}
                </p>
              ) : null}
              <GlassDialogFooter>
                <GlassDialogClose disabled={saving}>取消</GlassDialogClose>
                <GlassDialogClose variant="solid" value="save" disabled={saving}>
                  {saving ? '保存中…' : '保存设置'}
                </GlassDialogClose>
              </GlassDialogFooter>
            </form>
          </>
        ) : null}
      </GlassDialogContent>
    </GlassDialog>
  )
}
