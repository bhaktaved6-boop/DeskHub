package com.deskhub.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

/**
 * DeskHub's home screen: a see-through WebView over the wallpaper running the same
 * app.js as the PC, with phone/bridge.js standing in for the PC's Python side.
 */
public class MainActivity extends Activity {
    static final String EXTRA_QUICK_ADD = "quickadd";
    static final String EXTRA_RUN = "runAutomation";

    WebView web;
    private boolean pageReady = false;
    private String pendingJs = null;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Window w = getWindow();
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.TRANSPARENT);
        w.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        w.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        Notify.ensureChannel(this);

        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setTextZoom(100);
        web.addJavascriptInterface(new Bridge(this), "Android");
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.d("DeskHub", m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                String u = r.getUrl().toString();
                if (u.startsWith("file:///android_asset/")) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl())); } catch (Exception ignored) {}
                return true;
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                pageReady = true;
                applyInsets();
                if (pendingJs != null) { js(pendingJs); pendingJs = null; }
            }
        });
        web.setOnApplyWindowInsetsListener((v, insets) -> {
            lastTop = insets.getSystemWindowInsetTop();
            lastBottom = insets.getSystemWindowInsetBottom();
            applyInsets();
            return insets;
        });
        setContentView(web);
        web.loadUrl("file:///android_asset/ui/index.html");

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
        Alarms.rescheduleAll(this);
        handleIntent(getIntent(), true);
    }

    private int lastTop = 0, lastBottom = 0;

    private void applyInsets() {
        if (!pageReady) return;
        float d = getResources().getDisplayMetrics().density;
        js("document.documentElement.style.setProperty('--sat','" + Math.round(lastTop / d) + "px');"
                + "document.documentElement.style.setProperty('--sab','" + Math.round(lastBottom / d) + "px');");
    }

    void js(String code) {
        runOnUiThread(() -> {
            if (web != null) web.evaluateJavascript(code, null);
        });
    }

    /** Run once the page is up (or now, if it already is). */
    private void whenReady(String code) {
        if (pageReady) js(code); else pendingJs = (pendingJs == null ? "" : pendingJs + ";") + code;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent, false);
    }

    private void handleIntent(Intent intent, boolean first) {
        if (intent == null) return;
        if (intent.getBooleanExtra(EXTRA_QUICK_ADD, false) || "true".equals(intent.getStringExtra(EXTRA_QUICK_ADD))) {
            whenReady("setTimeout(()=>DeskHub.receive({type:'quickadd',data:{}}),300)");
        } else if (intent.getStringExtra(EXTRA_RUN) != null) {
            String id = JSONObject.quote(intent.getStringExtra(EXTRA_RUN));
            whenReady("setTimeout(()=>window.pywebview.api.run_automation(" + id + "),600)");
        } else if (!first && Intent.ACTION_MAIN.equals(intent.getAction()) && intent.hasCategory(Intent.CATEGORY_HOME)) {
            // Home pressed while already home: close what's open, then scroll back to the top.
            whenReady("if(!(window.DeskHub&&DeskHub.back())){const s=document.querySelector('.stage');s&&s.scrollTo({top:0,behavior:'smooth'})}");
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
        if (pageReady) js("window.__dhResume&&__dhResume()");
    }

    @Override
    protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        // A home screen has nowhere to go back to: Back only closes DeskHub's own overlays.
        js("window.DeskHub&&DeskHub.back()");
    }

    @Override
    protected void onDestroy() {
        if (web != null) { web.destroy(); web = null; }
        super.onDestroy();
    }
}
