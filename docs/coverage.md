# v0.20.0 功能和验证范围

Worker Orchestrator 自己实现会话、模型协议、知识检索、工具授权、桌面和手机界面。应用不调用 Alma 的程序、服务或数据库。普通项目不需要 herdr 或 Git。要查看已有的 herdr 终端，需要本机运行 herdr-core。要调用外部模型或工人，需要自己的端点、账号或可执行程序。

对照范围为 [Alma 产品页](https://alma.now/)、[产品文档](https://alma.now/docs/)、[herdr 客户端说明](https://alma.now/docs/features/herdr)、[工具说明](https://alma.now/docs/features/tools)和 [Claude Projects 使用说明](https://support.claude.com/en/articles/9519177-how-can-i-create-and-manage-projects)。界面、存储格式和程序均由本仓库维护。下表按可执行操作说明差异，不承诺与其他产品逐项等价。

## 现在可以做什么

| 场景 | 本版实现 | 边界 |
| --- | --- | --- |
| 对话和模型 | [本机推理、四类模型协议](assistant.md)、流式生成、停止、切换模型、分支、收藏、用量和对比 | 预设需要可用的模型标识。部分模型不支持图片、工具、温度或推理强度。未逐个调用付费平台。 |
| 项目 | [项目主页、文档、指令、记忆、跨会话检索、看板、提示词、归档与移动](projects.md) | 大资料库进行本地关键词选段，可能遗漏同义词。共享使用导出副本或可撤销的只读 MCP，未实现 Claude 团队权限和云端协作。 |
| 个人资料 | 记忆可逐条读写、停用或删除。支持自定义角色、讨论组、模板和技能 | 记忆默认手选。自动匹配需开启，使用本机规则。不会把所有对话自动交给后台模型。 |
| 产物 | 侧边编辑、版本恢复、数学公式、化学式、表格和图表。HTML 和 JS 可以在隔离框确认运行 | 不提供通用云端执行环境。脚本仍可能消耗本机资源。 |
| 工具和编程 | [外部 MCP](assistant.md#连接-mcp)、只读 Git 查看、独立分支提案、[多工人调度与复核](workflow.md) | 工具逐项确认。任意系统命令、登录和权限提示留在原程序。模型不会绕开核对界面替人授权。 |
| 搜索和浏览器 | 公开检索、隔离浏览、点击链接、前进后退、摘录和手机共享 | 只读公开 HTTPS 页面，禁用站点脚本、表单提交和个人浏览器登录态。未实现 Chrome 登录态中继或任意脚本求值。 |
| 终端和收件箱 | [本机 herdr-core](agent-inbox.md#herdr-终端)、实时观察、父子终端、状态、文件和消息确认、用户选定的记录导入 | 既有终端只读。单行消息和文件仅发给本次受管的就绪助手。没有自动发现所有第三方历史、第三方订阅余量和多账号切换。 |
| 手机 | [多台电脑、双端核对、细分授权、消息和照片、网页翻页、终端和屏幕查看](mobile.md) | WebRTC 直连或自备中继。没有官方托管中继、系统级远程键鼠和常驻推送。iOS 提供源码和模拟器包，Android 为预览签名。 |
| 数据与提醒 | 聊天文字备份与副本导入、项目单独备份、今日动态、草稿、到期提醒 | 保留本机数据。无托管账号同步，不会在退出后自动发起模型请求。 |

## 如何复验

- `deno task check`、`deno task lint` 与 `deno task test` 覆盖后端、权限、模型协议、项目、工作树、归档与移动端配对。协议测试使用本地模型服务夹具。
- `deno task schedule:lab` 生成离线调度实验台。可使用[加权任务示例](../examples/weighted-plan.json)比较两种排队策略，预演耗时按相对工作量计算。浏览器回归命令为 `deno task test:schedule-ui`。
- `deno task test:assistant-ui` 与 `deno task test:inbox-ui` 覆盖两种工作模式、对话和项目、窄屏、键盘、交互产物、嵌入面板及两台电脑的配对流程。可运行 [Playwright 与无障碍检查](../panel-ui/README.md#assistant-projects-and-mobile)。截图使用合成内容。屏幕传输测试使用测试画布。
- [桌面打包验证](desktop.md#构建与验证)区分压缩包完整性、进程启动和真实推理。v0.19.0 发布时在 Mac ARM64 上验证了 Qwen3 0.6B 与 4B 的项目知识问答、停止进程、网页阅读和系统文字提取。其他平台的进程检查不代表逐一测试了相同硬件上的模型速度、GPU 与 OCR。
- [移动构建](../.github/workflows/mobile.yml)在 Android 和 iOS 模拟器启动客户端并检查 WebRTC。桌面与手机页面间的配对、消息、画面和撤销使用独立浏览器页面测试。真实手机、蜂窝跨网及不同运营商的 TURN 环境尚未实测。
- [持续集成](https://github.com/FelixJiashengFu/worker-orchestrator/actions)记录每个提交的具体环境。安装前核对[正式发布页](https://github.com/FelixJiashengFu/worker-orchestrator/releases/tag/v0.20.0)的构建文件和 SHA-256 清单。
