import { App, applyDocumentTheme, type McpUiHostContext } from '@modelcontextprotocol/ext-apps'

/**
 * Runs only when the worker panel is embedded in a host such as Antigravity. The page itself
 * (server/panel.ts) is the same one the browser shows: this script connects to the host and hands the
 * page a function that answers its requests through the server's app-only `panel_request` tool.
 */
type Options = { method?: string; body?: string }
type Reply = { ok: boolean; status: number; json: () => Promise<unknown> }
type BridgeWindow = Window & { panelBridge?: (request: (path: string, options?: Options) => Promise<Reply>) => void }

const app = new App({ name: 'worker-panel', version: '1' }, {})

function applyTheme(context: McpUiHostContext | undefined) {
  if (context?.theme) applyDocumentTheme(context.theme)
}

async function request(path: string, options: Options = {}): Promise<Reply> {
  const result = await app.callServerTool({
    name: 'panel_request',
    arguments: { path, method: options.method ?? 'GET', ...(options.body ? { body: JSON.parse(options.body) } : {}) },
  })
  const answer = result.structuredContent as { status: number; body: unknown } | undefined
  if (result.isError || !answer) throw new Error('The host could not reach the worker service')
  return { ok: answer.status < 400, status: answer.status, json: () => Promise.resolve(answer.body) }
}

// Handlers first: the host may deliver the tool result right after connecting.
app.onhostcontextchanged = applyTheme
app.ontoolresult = (result) => {
  const runId = (result.structuredContent as { runId?: string } | undefined)?.runId
  if (runId) document.dispatchEvent(new CustomEvent('worker-panel-focus', { detail: { runId } }))
}

const hand = (window as BridgeWindow).panelBridge
app.connect().then(
  () => {
    applyTheme(app.getHostContext())
    hand?.(request)
  },
  () => hand?.(() => Promise.reject(new Error('Not connected to the host'))),
)
