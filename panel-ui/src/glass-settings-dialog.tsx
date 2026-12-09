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
  modelOptions: string[]
  effortOptions: string[]
}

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
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const editorRef = useRef<EditorPayload | null>(null)
  const modelRef = useRef('')
  const effortRef = useRef('')
  const busyRef = useRef(false)

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<EditorPayload>).detail
      if (!detail || typeof detail !== 'object' || busyRef.current) return
      busyRef.current = true
      editorRef.current = detail
      modelRef.current = detail.model
      effortRef.current = detail.effort
      setEditor(detail)
      setModel(detail.model)
      setEffort(detail.effort)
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
              const reply = await fetch(url, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: chosenModel, effort: chosenEffort }),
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
              setError('无法保存，请检查面板连接后重试。')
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
            <GlassDialogDescription>设置在工人下一次启动或重试时生效。</GlassDialogDescription>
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
