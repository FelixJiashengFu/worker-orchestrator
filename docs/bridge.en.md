# Connections and remote work

[Home](../README.en.md) · [中文完整说明](bridge.md)

Use Deno 2.7 or newer for Hub and cloud file locks, Git 2.38 or later and an initialized Git repository. All 15 local host integrations expose the same 25 core tools. Clients with embedded panels also get `panel` and `panel_request`. Start a new host session after upgrading. The following checks do not make model calls.

| Tool | Example arguments | Expected result |
|---|---|---|
| `plan` | [ACP sample](../examples/acp-plan.json) | Two independent investigations and a comparison |
| `engines` | `{}` | 12 local CLI entries, 13 ACP presets, 2 cloud connectors and any custom engines |
| `quota` | `{"engines":["codex","muse"]}` | Provider observations, reset times and availability |
| `inbox` | `{"action":"list","filter":"attention"}` | Grouped conversations, status and explicit handoff previews |
| `bot` | `{"command":"/active dsh"}` | Local status search, archived attempts, stop and retry previews |
| `sessions` | `{"limit":5}` | Run and task IDs, session IDs, engines and states |

## Step Code and Antigravity

Use the Step Code plugin ZIP or generate a TOML entry with `deno task host stepfun --check`. A plugin can expose `deepseek-harness__harness__plan` while a manually configured server can expose `harness__plan`. Verify your model access before dispatching. The Step Code CLI and ACP engines are `stepfun` and `stepfun-acp`. For Antigravity, use `antigravity` or `antigravity-acp`. Both new integrations require explicit engine selection. The [host table](hosts.md) covers the other local assistants and their individual config formats.

## Qoder

Install the [native CLI](https://docs.qoder.com/cli/installation), then run `qoder login` and `qoder plugins install .` from this checkout. Start a new session and ask the harness to run `plan` on [this example](../examples/qoder-plan.json) without dispatch. The [plugin manifest](../.qoder-plugin/plugin.json) loads skills and the shared stdio server. Import the folder in Qoder IDE to install it separately if needed.

Use `qoder` for headless editing or `qoder-acp` for ACP v1. Set `DS_WORKERS_QODER` to the CLI path if needed. `DS_WORKERS_QODER_ACP` overrides it for ACP. To pin both workers to a model your account can use, set `DS_WORKERS_QODER_MODEL` to its ID. An explicit task model takes precedence. Use `qoder --list-models` to check availability. CLI sign-in does not guarantee access to Auto. Report-only tasks request file reading tools, writers also get Edit and Write. Both disable nested MCP servers and omit shell tools. The worktree is not an OS sandbox.

## ACP v1

Install and authenticate the relevant CLI first. The presets are `muse-acp`, `claude-acp`, `opencode-acp`, `qoder-acp`, `stepfun-acp`, `antigravity-acp`, `kimi-acp`, `cursor-acp`, `devin-acp`, `dsh-acp`, `minimax-acp`, `zcode-acp` and `grok-acp`. Use `DS_WORKERS_MUSE_ACP` and equivalent uppercase names to override executable paths. To add a custom agent, set `DS_WORKERS_CUSTOM_ENGINES` to a JSON array or a file containing one.

```json
[{"id":"editor-acp","kind":"acp","label":"Editor","bin":"my-agent","prefixArgs":["acp"],"permissionPolicy":"deny"}]
```

The [ACP v1 client](https://agentclientprotocol.com/protocol/v1/session-setup) uses each task's worktree, negotiates settings, collects streamed messages and ignores replayed history. Specify an advertised model or use `model: ""` for the provider default. Supported settings are confirmed with the agent. An eligible retry loads the previous session when supported. Cancellation sends `session/cancel` before closing the child. Review and research start fresh.

The client offers no filesystem or terminal capability. Tool consent defaults to denial. The optional custom `allow-once` policy automatically approves each one-time request, except in report-only roles. The agent controls its own sandbox. A Git worktree does not confine a process.

## Quota

`quota` and `engines` with `includeQuota: true` may contact signed-in providers. Codex reads [app-server rate limits](https://developers.openai.com/codex/app-server), Muse reads [subscription usage](https://dev.meta.ai/docs/muse-code/subscriptions), and the DeepSeek engines use the [official balance API](https://api-docs.deepseek.com/api/get-user-balance/). Kimi Code and MiniMax use available provider windows. For MiniMax, select a specific model with one engine. Native Claude subscriptions are separate from the `claude` entry backed by DeepSeek.

Unsupported providers, API-key accounts without reported subscription data, and failures return `unknown`. Cache lifetime is at most 60 seconds, 10 for unknown results, bounded by the next reset. Set `refresh: true` for a fresh reading. Optionally set `DS_WORKERS_QUOTA_COMMANDS` to a trusted engine-to-argv map. A command prints JSON with `status` and optional `windows`, each with `label`, `remainingPercent` and optional ISO `resetsAt`. Do not put secrets in command arguments or responses.

Dispatch defaults to `quotaPolicy: "off"`. Use `warn` for information or `block` to reject confirmed exhaustion at dispatch, launch and retry. Reads cannot reserve provider credits.

## Shared Hub

From the plugin root run `deno task hub`. Keep that process running, then connect new host sessions with the same `DS_WORKERS_HOME`. A second shell can use:

```powershell
deno task hub:status
'{"limit":5}' | deno task call sessions
Get-Content -Raw examples/acp-plan.json | deno task call plan
deno task hub:stop
```

The Hub owns all scheduling, provider settings, credentials and progress. Disconnecting one client leaves its workers running. Each client acknowledges its own review batches. Reconnect and use `sessions`, `result` and `retry` to recover work. A busy Hub rejects stop. A restarted Hub marks interrupted local tasks for explicit retry. Check remote billing before restarting a cloud job. `DS_WORKERS_HUB` supports `auto` (default), `required` and `off`. A proxy will never retry a lost request locally.

Only trusted local clients should use this service. Loopback HTTP binds a random port. Keep the state directory private, including `hub/hub.json`. Its bearer token permits running local commands. Never expose the port or copy credentials into prompts. The token rotates on restart. The client checks Hub identity before sending arguments.

- Authenticated routes include `GET /v1/health`, `GET /v1/tools`, `GET /v1/sessions`, `GET /v1/events`, `POST /v1/tools/{name}` and `POST /v1/stop`. Consecutive `deno task call` commands share one reader unless you set `DS_WORKERS_CLIENT_ID`. Use JSON arguments, an optional stable `X-Worker-Client` and `Authorization: Bearer <token>`. The stdio proxy handles these for you. Use `Accept: application/x-ndjson` for progress.
- For `dispatch`, an optional `Idempotency-Key` deduplicates matching requests per client within a 256-entry process-local window. A refused dispatch does not use up its key. Check status before retrying after a restart. SSE supports `Last-Event-ID` and 256 events. Resync on `reset`.
- Optional delivery requires `DS_WORKERS_WEBHOOK_URL` and `DS_WORKERS_WEBHOOK_SECRET` (at least 32 bytes) on the Hub process only. Choose a trusted HTTPS destination or local `http://127.0.0.1` with no query, userinfo or redirect. Verify `X-Worker-Signature` as `sha256=` plus hex HMAC-SHA256 over the timestamp header `X-Worker-Timestamp`, a dot and the raw body. Reject stale timestamps, use a constant-time comparison and deduplicate by `X-Worker-Event`. Events contain task metadata only. Four attempts use delays of 1, 2 and 4 seconds. Pending deliveries to the same destination survive restarts.

## Cursor Cloud and Devin

Keep cloud access disabled until authorized to incur charges and share data. In the trusted host set `DS_WORKERS_CLOUD=on` and supply `CURSOR_API_KEY` or `DEVIN_API_KEY` with `DEVIN_ORG_ID`. Limit access to authorized repositories. Never place secrets in prompts or project files. Each operation that submits or cancels work needs explicit consent. This example will not launch until authorized.

```json
{"action":"start","provider":"cursor","repo":"https://github.com/example/project","ref":"main","prompt":"Inspect the parser. Report only.","allowCloud":false}
```

- Use `cloud` for standalone work. Supply an optional unique UUID `cloudId` before submission for deduplication. Use `list` to locate receipts, `status` or `wait` for a result, `followup` with a prompt, and `cancel` to stop. `forget` removes a terminal local receipt. A wait timeout leaves remote billing active. An ambiguous response requires reconciliation at the provider.
- [Cursor v1](https://cursor.com/docs/cloud-agent/api/endpoints) tracks individual runs within a persistent agent. Automatic PRs and direct writes to the starting branch are disabled. Cursor may create new branches. [Devin v3](https://docs.devin.ai/v3-openapi.json) accepts a mode via `model` and an optional `maxAcuLimit`. Its ref is an instruction. Verify the actual remote commit. Cancelling Devin permanently terminates its session.
- To use a remote worker in `dispatch` select `cursor-cloud` or `devin-cloud` and give that task a `cloud` object containing `repo`, `delivery` and `allowCloud: true`. Use `delivery: "report"` with `role: "research"`. Only authorized research reports may be forwarded to cloud tasks, via `shareReports: true`. No local file, shared context, verification log or credential is attached.
- For `delivery: "patch"` use a published HEAD, top-level `base: "head"`, matching origin, a nonempty `files` list and no shared links or setup. Omit `ref` to pin the SHA. Only one fenced unified text diff is accepted. The orchestrator checks its scope and modes in a temporary index before applying it inside a worker worktree. A remote PR alone cannot satisfy a local review. Review returned code and use trusted verification commands. Run tests in an appropriate sandbox.
- Retry requires renewed authorization. Cancelling a managed task or timing out triggers a remote cancellation attempt. Check the cloud provider after lost connections or forced shutdowns. Local receipts and run logs can contain sensitive material.

Windows and Ubuntu CI cover the shipped and rebuilt Wasm, fake ACP peers, simulated HTTP provider responses and real local Git operations. CI does not use your subscriptions.
