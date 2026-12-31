package io.github.felixjiashengfu.orchestrator;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.view.WindowInsets;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Collections;

public final class PhoneActivity extends Activity {
    private static final String UI = "https://orchestrator.invalid/";
    private static final int PICK_IMAGE = 41;
    private ValueCallback<Uri[]> picker;
    private WebView web;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setDomStorageEnabled(false);
        s.setJavaScriptEnabled(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                if (r.isForMainFrame() && r.getUrl().toString().equals(UI) && "GET".equals(r.getMethod())) {
                    try {
                        return new WebResourceResponse("text/html", "UTF-8", 200, "OK",
                            Collections.singletonMap("Cache-Control", "no-store"), getAssets().open("index.html"));
                    } catch (IOException ignored) { }
                }
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked",
                    Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }
            @Override public void onPageFinished(WebView v, String url) {
                if (UI.equals(url) && getIntent().getBooleanExtra("self_test", false)) {
                    v.evaluateJavascript("Boolean(document.getElementById('join')?.onclick && isSecureContext && typeof RTCPeerConnection === 'function' && typeof CompressionStream === 'function' && crypto.subtle)",
                        result -> Log.i("OrchestratorTest", "WebRTC ready = " + result));
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> result, FileChooserParams params) {
                if (!UI.equals(v.getUrl()) || picker != null) return false;
                picker = result;
                Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("image/*");
                try { startActivityForResult(pick, PICK_IMAGE); }
                catch (android.content.ActivityNotFoundException ignored) { resolve(null); }
                return true;
            }
        });
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            web.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets pad = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                view.setPadding(pad.left, pad.top, pad.right, pad.bottom);
                return insets;
            });
        }
        setContentView(web);
        web.loadUrl(UI);
    }

    private void resolve(Uri value) {
        if (picker == null) return;
        picker.onReceiveValue(value == null ? null : new Uri[]{value});
        picker = null;
    }

    @Override protected void onActivityResult(int code, int status, Intent intent) {
        super.onActivityResult(code, status, intent);
        if (code != PICK_IMAGE) return;
        Uri value = intent != null && status == RESULT_OK ? intent.getData() : null;
        resolve(value != null && "content".equals(value.getScheme()) ? value : null);
    }

    @Override public void onDestroy() {
        resolve(null);
        web.stopLoading();
        web.destroy();
        super.onDestroy();
    }
}
