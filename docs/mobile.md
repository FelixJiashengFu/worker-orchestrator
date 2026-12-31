# 随身工作台

[桌面版](desktop.md) · [下载](https://github.com/FelixJiashengFu/worker-orchestrator/releases/tag/v0.19.0) · [能力和验证范围](coverage.md)

手机可以把多台电脑的工作动态合并到一张列表。每行都标明所属电脑，打开和回复时会回到对应的连接。电脑保留模型配置和对话数据库，两端都需要保持运行。

<img src="images/assistant-phone.png" width="338" alt="随身工作台正在阅读项目对话，使用演示数据">

## 选择客户端

| 环境 | 使用方式 |
| --- | --- |
| Android | [测试 APK](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.19.0/worker-orchestrator-android-preview-0.19.0.apk)。需要 Android 8+ 和支持 WebRTC、CompressionStream 的新版系统 WebView。使用当次 CI 的预览签名，不同构建不能保证覆盖安装，更新时可能需要先卸载旧预览客户端。 |
| iPhone 或 iPad | [iOS 源码包](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.19.0/worker-orchestrator-ios-source-0.19.0.zip)内含 Swift Playgrounds 应用项目。真机安装需在 Xcode 中选择自己的团队与可用标识并签名。也可以按下方说明使用 HTTPS 网页。 |
| Apple 芯片 Mac 上的 iPhone 模拟器 | [iOS 模拟器包](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.19.0/worker-orchestrator-ios-simulator-arm64-0.19.0.zip)。先在 Xcode 中启动 iOS 17+ 模拟器，解压后用 `xcrun simctl install booted Orchestrator.app` 安装。该包仅适用于模拟器。 |
| 其他设备 | [随身网页版](https://github.com/FelixJiashengFu/worker-orchestrator/releases/download/v0.19.0/worker-orchestrator-mobile-web-0.19.0.zip)。解压后用支持安全上下文的浏览器打开单文件，或放到自己信任的 HTTPS 静态站点。若文件预览器不支持 WebRTC，请改用浏览器或 HTTPS。 |

## 无需部署配对服务

1. 在电脑端打开「连接其他设备 → 离线配对」，复制以 `wo1.offer.` 开头的邀请。
2. 在手机端填写名称，粘贴这段邀请，点「请求配对」。把生成的 `wo1.answer.` 应答通过可信渠道送回电脑，点「核对连接」。两段内容都不要公开。
3. **对照六位数字。** 两端各自根据本次连接的 DTLS 证书计算。如果不一致，请拒绝重试。核对一致后再给电脑命名、选择授权范围并确认。
4. 如果有多台电脑，点手机上的「添加电脑」，为每台重复上述步骤。关闭页面、断开连接或退出电脑应用后需重新配对。

离线配对仅省去交换邀请所需的服务器。电脑和手机仍需网络互通，建议先在同一局域网试用。不同网络可在两端「跨网络连接」中配置自己信任的 STUN 或 TURN 服务及临时凭据。默认不提供公共中继。

## 授权范围

- **仅标题与进度**。默认只发送最近的助手和工人记录的标题、时间和状态，包含的标题也可能涉及私人信息。
- **允许查看正文**。仅在手机点开具体对话后同步最近的文字。电脑可另行指定共享的只读终端。屏幕中可能有私密数据，请核对后再共享。
- **允许回复**。在手机预览实际目标与材料，点击确认才会发送。电脑还可单独允许新建助手对话并指定新对话所属的项目。选择项目后，手机预览也能看到本轮使用的项目资料。手机照片先缩小并转为 JPEG，点预览后先传给电脑，确认后才交给模型。仅支持文字的模型无法接收原图。
- **共享网页**。电脑先在隔离浏览器中打开公开页面，回到设备页选择「共享当前网页」。默认只读。勾选翻页权限后，手机可以请求上一屏、下一屏和打开同一网站内列出的链接。共享时不提供任意网址输入、脚本、表单和登录操作。切换来源或关闭网页后停止共享。
- **共享画面**。配对后每次都要在电脑上主动点击「共享画面」并选择窗口。手机可全屏或在支持的浏览器中画中画观看。当前不发送麦克风、全局键鼠、剪贴板或系统级控制。窗口缺少屏幕共享能力时，可在设备页通过系统浏览器打开工作台后重新配对。

每个电脑窗口最多建立 4 条连接，列表覆盖最近 32 条助手对话和 48 条工人记录。提醒依赖当前浏览器和前台连接，不保证手机休眠时推送。关闭设备上的页面会清除该端的当前会话视图。桌面端随时可以断开单一或全部设备。

## 可选的二维码入口

本机「邀请设备」默认打开隔离预览页面。要让手机扫码连接，可以把独立的配对服务放在可信 HTTPS 地址。它只提供客户端静态资源和一次性信令，不提供控制面板 API。下面的地址仅为示例。

```sh
export WO_MOBILE_PORT=18464
export WO_MOBILE_ORIGIN=https://phone.example.org
deno task app --browser
```

把可信 TLS 网关仅转发到 `127.0.0.1:18464`，保留正确的 Host 和 Origin。直接绑定其他本机地址时，还需要设置 `WO_MOBILE_HOST`、`WO_MOBILE_TLS_CERT` 和 `WO_MOBILE_TLS_KEY`，并使用手机信任的证书。请勿对外暴露桌面主面板、模型服务或 herdr 套接字。二维码邀请约两分钟有效，手动邀请由页面在五分钟后关闭。

## 本地构建

```sh
python3 -B mobile/bundle.py dist
python3 -B mobile/build.py ios-source dist
python3 -B mobile/build.py ios dist --test
python3 -B mobile/build.py android dist
```

模拟器构建需要 Xcode，Android 构建使用 Linux、JDK、Android SDK 35 和 Build Tools 35.0.1。CI 会生成一次性预览证书并验证 APK，启动 Android 和 iPhone 模拟器检查入口、WebRTC、压缩和证书核对所需 API。请为正式商店发布使用自己的签名与分发流程。
