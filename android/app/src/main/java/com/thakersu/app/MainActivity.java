package com.thakersu.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.widget.TextView;
import android.view.Gravity;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONObject;

import java.io.IOException;
import java.io.OutputStream;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://sultan170017.github.io";
    private static final String START = ORIGIN + "/Thaker-Su/";
    private static final String PATH = "/Thaker-Su/";
    private static final int PICK = 1;
    private static final int SAVE = 2;
    private static final int MAX_DOWNLOAD = 65 * 1024 * 1024;
    private WebView web;
    private ValueCallback<Uri[]> chooser;
    private String pendingDownload;
    private TextView status;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        web.setBackgroundColor(0xff101522);
        status = new TextView(this);
        status.setGravity(Gravity.CENTER);
        status.setTextColor(0xffedf2ff);
        status.setBackgroundColor(0xff101522);
        status.setPadding(24, 24, 24, 24);
        status.setOnClickListener(view -> checkWebsite(state));
        setContentView(status);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setSupportMultipleWindows(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !permitted(request.getUrl());
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams options) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = callback;
                try {
                    startActivityForResult(options.createIntent(), PICK);
                } catch (ActivityNotFoundException error) {
                    chooser.onReceiveValue(null);
                    chooser = null;
                    notifyError();
                }
                return true;
            }
        });
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "ThakerFiles", Collections.singleton(ORIGIN),
                (view, message, origin, isMainFrame, reply) -> {
                    if (!isMainFrame || view.getUrl() == null || !permitted(Uri.parse(view.getUrl()))) return;
                    receiveDownload(message.getData());
                });
        }
        checkWebsite(state);
    }

    private void checkWebsite(Bundle savedView) {
        status.setEnabled(false);
        status.setText("جارٍ التحقق من الموقع…\nChecking the website…");
        new Thread(() -> {
            boolean available = hasCurrentWebsite();
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                if (available) {
                    setContentView(web);
                    if (savedView == null || web.restoreState(savedView) == null) web.loadUrl(START);
                } else {
                    status.setEnabled(true);
                    status.setText("تعذر فتح Thaker Su V2. اضغط لإعادة المحاولة.\nThaker Su V2 is unavailable. Tap to retry.");
                }
            });
        }).start();
    }

    private static boolean hasCurrentWebsite() {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(START + "android-version.txt").openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(8000);
            connection.setUseCaches(false);
            if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) return false;
            try (InputStream stream = connection.getInputStream()) {
                ByteArrayOutputStream data = new ByteArrayOutputStream();
                byte[] bytes = new byte[32];
                int length;
                while (data.size() < 32 && (length = stream.read(bytes)) != -1) data.write(bytes, 0, length);
                return "thaker-su-v2".equals(new String(data.toByteArray(), StandardCharsets.UTF_8).trim());
            }
        } catch (IOException error) {
            return false;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static boolean permitted(Uri uri) {
        return "https".equals(uri.getScheme()) && "sultan170017.github.io".equals(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443)
            && uri.getPath() != null && uri.getPath().startsWith(PATH);
    }

    private void receiveDownload(String payload) {
        if (payload == null || payload.length() > MAX_DOWNLOAD || pendingDownload != null) return;
        try {
            JSONObject object = new JSONObject(payload);
            String filename = object.getString("filename");
            String data = object.getString("data");
            String mime;
            if (filename.endsWith(".pdf")) mime = "application/pdf";
            else if (filename.endsWith(".docx")) mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
            else if (filename.endsWith(".txt")) mime = "text/plain";
            else return;
            int comma = data.indexOf(',');
            if (!filename.matches("Thaker-Su-[a-z]+[.][a-z]+") || comma < 0 || !data.substring(0, comma).endsWith(";base64")) return;
            pendingDownload = data.substring(comma + 1);
            Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(mime).putExtra(Intent.EXTRA_TITLE, filename);
            startActivityForResult(save, SAVE);
        } catch (Exception error) {
            pendingDownload = null;
            notifyError();
        }
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == PICK && chooser != null) {
            chooser.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            chooser = null;
        }
        if (code == SAVE) {
            String encoded = pendingDownload;
            pendingDownload = null;
            if (result != RESULT_OK || data == null || data.getData() == null || encoded == null) return;
            new Thread(() -> {
                try (OutputStream output = getContentResolver().openOutputStream(data.getData())) {
                    if (output == null) throw new IOException();
                    output.write(Base64.decode(encoded, Base64.DEFAULT));
                } catch (IOException | IllegalArgumentException error) {
                    runOnUiThread(this::notifyError);
                }
            }).start();
        }
    }

    private void notifyError() {
        Toast.makeText(this, "تعذر فتح الملف أو حفظه / File operation failed", Toast.LENGTH_SHORT).show();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        web.saveState(state);
        super.onSaveInstanceState(state);
    }

    @Override public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }
}
