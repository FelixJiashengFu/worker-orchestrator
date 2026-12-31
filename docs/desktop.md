# 安装独立桌面版

[返回主页](../README.md) · [v0.20.0 全部下载](https://github.com/FelixJiashengFu/worker-orchestrator/releases/tag/v0.20.0) · [模型设置](assistant.md) · [手机配对](mobile.md)

桌面包自带 Deno、推理引擎、浏览器驱动和应用资源。完整解压到自己的目录，保留内部路径。启动会打开本机工作台。首次进入「模型与连接」后再决定使用哪个模型。

只想比较排期时，可单独[下载离线调度实验台](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-schedule-lab-0.20.0.html)。Windows 和 Linux 包中的 `Schedule-Lab.html` 在启动器旁，Mac 包中的同名文件位于 `Worker Orchestrator.app/Contents/Resources/workspace/`。用浏览器打开即可，无需运行桌面服务。

| 平台 | 下载和启动 |
| --- | --- |
| macOS 13.3+，Apple 芯片 | [arm64](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-macos-arm64-0.20.0.zip)，双击 `Worker Orchestrator.app`。 |
| macOS 13+，Intel | [x64](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-macos-x64-0.20.0.zip)，双击应用。 |
| Windows | [x64](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-windows-x64-0.20.0.zip) 或 [ARM64](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-windows-arm64-0.20.0.zip)，运行 `Open Worker Orchestrator.cmd`。 |
| Linux，glibc | [x64](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-linux-x64-0.20.0.zip) 或 [ARM64](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-linux-arm64-0.20.0.zip)，运行 `./open-orchestrator`。 |

Mac 版使用 Swift、AppKit 和 WKWebView。应用只有本地临时签名，没有 Apple Developer ID 公证。请先检查下载来源与摘要。系统可能阻止打开，可按系统提供的安全提示处理，或使用下方源码入口。Windows 与 Linux 使用本机浏览器的独立窗口或标签页。运行时保留启动终端，按 Ctrl+C 停止。关闭工作台前先确认由它发起的任务已经结束，退出服务会停止本机推理、设备连接与未完成的生成。

### 核对下载文件

下载同一版本的 [SHA256SUMS](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/SHA256SUMS)。可直接将下列命令输出和清单上的同名文件比对。完整下载后在该目录运行 `shasum -a 256 -c SHA256SUMS` 或 `sha256sum -c SHA256SUMS`。

```sh
shasum -a 256 worker-orchestrator-macos-arm64-0.20.0.zip
```

```powershell
Get-FileHash -Algorithm SHA256 .\worker-orchestrator-windows-x64-0.20.0.zip
```

### 运行源码

下载[完整源码](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.20.0/worker-orchestrator-0.20.0.zip)，安装 Deno 2.7+ 并进入包含 `deno.json` 的目录。macOS 可以双击 `Open Worker Orchestrator.command`。

```sh
deno task app
deno task app --browser
deno task projects
deno task inbox:herdr
```

这些命令分别进入独立助手、浏览器标签、工人项目和只读 herdr 入口。选一个运行即可。源码默认不附推理二进制。可指定 `WO_LLAMA_SERVER`，也可连接自己的模型服务。[安装编程助手插件](installation.md)与普通桌面使用互相独立。

### 哪些功能还需要本机组件

- 直接对话、个人项目、看板和本机记忆无需 Git。只有关联仓库、检查提交或派发工人时才需要 Git 2.38+。执行工人任务还需要对应 CLI 和可用的模型授权。
- 网页画面使用本机 Chrome、Chromium 或 Edge。没有这些浏览器仍可使用公开资料检索。本机终端观察使用可选的 [herdr-core](https://github.com/herdrdev/herdr-core)，只需启动一次 `hc server start`。
- 内置模型首次下载后可以离线运行。Linux 推理引擎来自 Ubuntu 构建，较旧的 glibc 或缺失的系统动态库可能不兼容。Mac 的系统 OCR 不依赖 Python。办公文档及其他平台的可选提取器见[文件与预览](projects.md#文件与预览)。

## 更新和迁移

包目录不保存模型和会话。默认数据目录为 `~/.deepseek-harness`，升级时先退出旧进程、备份数据，再解压新包。多窗口可共享同一份 SQLite 数据。希望试用独立目录时，请在启动前设置 `DS_WORKERS_HOME`。请勿把包含聊天内容的数据库纳入公开 Git 仓库。

## 构建与验证

在干净的 Git 快照根目录使用 Python 3.12+、curl 和目标平台的系统工具。Mac 需要 Xcode 命令行工具，Intel 版还需要 CMake 与 Ninja。打包脚本从官方发布渠道获取 Deno、llama.cpp 及 Playwright 驱动，分别核对锁定摘要。模型权重不会写入压缩包。

```sh
python3 -B desktop/package.py --cache /tmp/wo-build --output dist darwin-arm64
python3 -B desktop/verify.py --launch dist/worker-orchestrator-macos-arm64-0.20.0.zip
```

其他目标为 `darwin-x64`、`linux-x64-glibc`、`linux-arm64-glibc`、`win32-x64` 和 `win32-arm64`。Mac 目标在 macOS 上构建。仅对当前机器兼容的压缩包使用 `--launch`。该检查在隔离数据目录与空 Deno 缓存中验证打包运行时、浏览器驱动、推理程序、服务启动和个人项目读写。

- [Deno 锁定清单](../desktop/runtime-lock.json)及[许可](../desktop/DENO-LICENSE.md)
- [llama.cpp 锁定清单](../desktop/inference-lock.json)及[许可](../desktop/LLAMA-LICENSES.txt)
- [Playwright 包锁](../test/browser/package-lock.json)，对应许可随驱动保存在桌面包内 `desktop/reader/`
- [前端依赖和构建说明](../panel-ui/README.md)，应用资源附有 KaTeX、mhchem、Highlight.js 和 xterm.js 的许可与说明
