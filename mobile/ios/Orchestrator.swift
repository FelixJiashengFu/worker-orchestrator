import SwiftUI
import WebKit

@main
struct OrchestratorApp: App {
  var body: some Scene {
    WindowGroup {
      PhoneView().ignoresSafeArea(.container, edges: .horizontal)
    }
  }
}

struct PhoneView: UIViewRepresentable {
  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeUIView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.allowsInlineMediaPlayback = true
    config.allowsPictureInPictureMediaPlayback = true
    config.mediaTypesRequiringUserActionForPlayback = []
    let web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = context.coordinator
    web.allowsLinkPreview = false
    web.allowsBackForwardNavigationGestures = false
    #if SWIFT_PACKAGE
      let file = Bundle.module.url(forResource: "index", withExtension: "html")
    #else
      let file = Bundle.main.url(forResource: "index", withExtension: "html")
    #endif
    guard let url = file else { return web }
    context.coordinator.page = url
    web.loadFileURL(url, allowingReadAccessTo: url)
    return web
  }

  func updateUIView(_ web: WKWebView, context: Context) {}

  final class Coordinator: NSObject, WKNavigationDelegate {
    var page: URL?
    func webView(
      _ web: WKWebView, decidePolicyFor action: WKNavigationAction,
      decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
      guard let target = action.request.url, target == page, action.targetFrame?.isMainFrame == true
      else {
        decisionHandler(.cancel)
        return
      }
      decisionHandler(.allow)
    }
    #if targetEnvironment(simulator)
      func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
        guard CommandLine.arguments.contains("--verify-ui") else { return }
        web.evaluateJavaScript(
          """
          Boolean(document.getElementById('join')?.onclick && isSecureContext &&
          typeof RTCPeerConnection === 'function' && typeof CompressionStream === 'function' &&
          crypto.subtle)
          """
        ) { value, _ in
          let status = (value as? Bool == true) ? "ready" : "unavailable"
          let result = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ready.txt")
          try? status.write(to: result, atomically: true, encoding: .utf8)
        }
      }
    #endif
  }
}
