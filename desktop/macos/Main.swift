import AppKit
import WebKit

@main
@MainActor
final class Application: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate,
  WKDownloadDelegate
{
  private var panel: NSWindow!
  private var web: WKWebView!
  private var service: Process?
  private let control = Pipe()
  private var port: Int?
  private var stopping = false
  private let smoke = CommandLine.arguments.contains("--verify-ui")
  private var resources: [ObjectIdentifier: WKDownload] = [:]

  static func main() {
    let app = NSApplication.shared
    let delegate = Application()
    app.delegate = delegate
    app.setActivationPolicy(delegate.smoke ? .accessory : .regular)
    app.run()
    withExtendedLifetime(delegate) {}
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApplication.shared.mainMenu = menu()
    panel = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1220, height: 846),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false
    )
    panel.title = "Worker Orchestrator"
    panel.minSize = NSSize(width: 390, height: 520)
    panel.isReleasedWhenClosed = false
    panel.center()
    if !smoke { panel.setFrameAutosaveName("Orchestrator Workspace") }
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let view = WKWebView(frame: panel.contentView!.bounds, configuration: config)
    view.autoresizingMask = [.width, .height]
    view.navigationDelegate = self
    view.uiDelegate = self
    view.allowsBackForwardNavigationGestures = false
    self.web = view
    panel.contentView = view
    if !smoke {
      panel.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
    }
    do { try start() } catch { report("未能启动内置服务。请重新解压完整安装包。") }
    if smoke {
      DispatchQueue.main.asyncAfter(deadline: .now() + 35) { [weak self] in
        if self?.stopping == false { self?.report("UI verification timed out") }
      }
    }
  }

  private func menu() -> NSMenu {
    let root = NSMenu()
    func add(_ name: String) -> NSMenu {
      let sub = NSMenu(title: name)
      let item = NSMenuItem()
      item.submenu = sub
      root.addItem(item)
      return sub
    }
    let main = add("Orchestrator")
    main.addItem(
      withTitle: "关于 Worker Orchestrator",
      action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    main.addItem(.separator())
    main.addItem(withTitle: "隐藏", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    main.addItem(
      withTitle: "退出", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let chat = add("对话")
    for (title, key, action) in [
      ("新对话", "n", #selector(newChat)), ("搜索", "k", #selector(search)),
      ("项目", "p", #selector(projects)), ("模型与连接", ",", #selector(settings)),
    ] {
      let m = chat.addItem(withTitle: title, action: action, keyEquivalent: key)
      m.target = self
    }
    let edit = add("编辑")
    for (label, key, action) in [
      ("撤销", "z", "undo:"), ("重做", "Z", "redo:"), ("剪切", "x", "cut:"), ("复制", "c", "copy:"),
      ("粘贴", "v", "paste:"), ("全选", "a", "selectAll:"),
    ] {
      edit.addItem(withTitle: label, action: Selector(action), keyEquivalent: key)
    }
    let window = add("窗口")
    window.addItem(
      withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    window.addItem(
      withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    NSApp.windowsMenu = window
    return root
  }

  @objc private func newChat() {
    web.evaluateJavaScript(
      "if(!document.querySelector('#desk-sheet[open]'))document.getElementById('desk-new')?.click()"
    )
  }
  @objc private func search() {
    web.evaluateJavaScript("document.getElementById('desk-menu')?.click()")
  }
  @objc private func projects() {
    web.evaluateJavaScript("document.getElementById('desk-projects')?.click()")
  }
  @objc private func settings() {
    web.evaluateJavaScript("document.querySelector('#desk-ai-foot button')?.click()")
  }

  private func start() throws {
    guard let root = Bundle.main.resourceURL?.appendingPathComponent("workspace") else {
      throw CocoaError(.fileNoSuchFile)
    }
    let binary = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/deno")
    let process = Process()
    process.executableURL = binary
    process.currentDirectoryURL = root
    process.arguments = [
      "run", "--no-config", "--quiet", "-A", "scripts/desktop.ts", "--assistant",
    ]
    var env = ProcessInfo.processInfo.environment
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    env["PATH"] = [
      binary.deletingLastPathComponent().path, "/opt/homebrew/bin", "/usr/local/bin",
      home + "/.local/bin", home + "/.deno/bin", env["PATH"] ?? "/usr/bin:/bin",
    ].joined(separator: ":")
    env["DENO_NO_UPDATE_CHECK"] = "1"
    if smoke {
      guard let testHome = env["WO_VERIFY_HOME"],
        testHome.hasPrefix(NSTemporaryDirectory()) || testHome.hasPrefix("/tmp/"),
        URL(fileURLWithPath: testHome).lastPathComponent.hasPrefix("wo-verify-")
      else { throw CocoaError(.fileReadNoPermission) }
      env["DS_WORKERS_HOME"] = testHome
    }
    process.environment = env
    let output = Pipe()
    process.standardInput = control
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    process.terminationHandler = { [weak self] _ in
      DispatchQueue.main.async {
        guard let self, !self.stopping else { return }
        self.report("本机服务已退出。请重新打开应用。")
      }
    }
    try process.run()
    self.service = process
    let reader = output.fileHandleForReading
    DispatchQueue.global().async { [weak self] in
      var line = Data()
      while line.count < 512, let data = try? reader.read(upToCount: 1), !data.isEmpty {
        if data.first == 10 { break }
        line.append(data)
      }
      let address = String(decoding: line, as: UTF8.self)
      DispatchQueue.main.async {
        guard let self, !self.stopping else { return }
        guard let url = URL(string: address), url.scheme == "http", url.host == "127.0.0.1",
          url.port != nil, url.path.hasPrefix("/open/")
        else {
          self.report("本机服务没有返回可用窗口。")
          return
        }
        self.port = url.port
        self.web.load(URLRequest(url: url))
      }
    }
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = navigationAction.request.url else {
      decisionHandler(.cancel)
      return
    }
    if navigationAction.shouldPerformDownload
      || url.scheme == "blob" && navigationAction.navigationType == .linkActivated
    {
      decisionHandler(.download)
      return
    }
    if url.scheme == "http" && url.host == "127.0.0.1" && url.port == port
      || url.scheme == "about" && navigationAction.targetFrame?.isMainFrame == false
    {
      decisionHandler(.allow)
      return
    }
    if navigationAction.navigationType == .linkActivated && navigationAction.sourceFrame.isMainFrame
      && ["https", "http"].contains(url.scheme ?? "")
    {
      NSWorkspace.shared.open(url)
    }
    decisionHandler(.cancel)
  }
  func webView(
    _ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) {
    resources[ObjectIdentifier(download)] = download
    download.delegate = self
  }
  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
    completionHandler: @escaping (URL?) -> Void
  ) {
    let save = NSSavePanel()
    save.nameFieldStringValue = URL(fileURLWithPath: suggestedFilename).lastPathComponent
    save.beginSheetModal(for: panel) { response in
      completionHandler(response == .OK ? save.url : nil)
    }
  }
  func downloadDidFinish(_ download: WKDownload) {
    resources.removeValue(forKey: ObjectIdentifier(download))
  }
  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    resources.removeValue(forKey: ObjectIdentifier(download))
  }
  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) {
    guard frame.isMainFrame else {
      completionHandler(nil)
      return
    }
    let picker = NSOpenPanel()
    picker.allowsMultipleSelection = parameters.allowsMultipleSelection
    picker.canChooseDirectories = false
    picker.beginSheetModal(for: panel) { result in
      completionHandler(result == .OK ? picker.urls : nil)
    }
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard smoke else { return }
    probe(0)
  }
  private func probe(_ stage: Int) {
    guard !stopping else { return }
    let actions = [
      "Boolean(document.querySelector('#desk[open] #desk-ai-input'))",
      "Boolean(document.querySelector('#desk[open] .desk-directory-head h1'))",
      "Boolean(document.querySelector('#desk[open] .desk-section-nav'))",
    ]
    web.evaluateJavaScript(actions[stage]) { [weak self] result, error in
      guard let self, !self.stopping else { return }
      if result as? Bool == true {
        if stage == 2 {
          print("Verified WKWebView: chat, projects, model settings")
          self.quitTest(0)
          return
        }
        if stage == 0 { self.projects() } else { self.settings() }
        self.probe(stage + 1)
      } else {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.probe(stage) }
      }
    }
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { report("界面已退出，请重新启动。") }
  private func report(_ message: String) {
    if stopping { return }
    if smoke {
      print(message)
      quitTest(1)
      return
    }
    let alert = NSAlert()
    alert.messageText = message
    alert.runModal()
    NSApp.terminate(nil)
  }
  private func quitTest(_ code: Int32) {
    stopping = true
    control.fileHandleForWriting.closeFile()
    service?.waitUntilExit()
    exit(code)
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if stopping { return .terminateNow }
    stopping = true
    control.fileHandleForWriting.closeFile()
    guard let child = service, child.isRunning else { return .terminateNow }
    DispatchQueue.global().async {
      child.waitUntilExit()
      DispatchQueue.main.async { sender.reply(toApplicationShouldTerminate: true) }
    }
    return .terminateLater
  }
}
