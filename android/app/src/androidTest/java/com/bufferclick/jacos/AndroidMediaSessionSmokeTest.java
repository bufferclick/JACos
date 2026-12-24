package com.bufferclick.jacos;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.webkit.WebView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONTokener;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public final class AndroidMediaSessionSmokeTest {

    @Test
    public void nativeMediaSessionAndForegroundServiceSurviveBackgrounding() throws Exception {
        android.app.Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        android.content.Context context = instrumentation.getTargetContext();
        File localAudio = new File(context.getCacheDir(), "jacos-android-media-smoke.wav");
        try (
            InputStream source = instrumentation.getContext().getAssets().open("android-media-smoke.wav");
            FileOutputStream destination = new FileOutputStream(localAudio)
        ) {
            byte[] buffer = new byte[8_192];
            int count;
            while ((count = source.read(buffer)) != -1) destination.write(buffer, 0, count);
        }
        String localAudioUrl = Uri.fromFile(localAudio).toString();
        Intent launchIntent = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        assertNotNull("JACos launcher activity was not found", launchIntent);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        Activity launched = instrumentation.startActivitySync(launchIntent);
        assertTrue("Launcher did not open MainActivity", launched instanceof MainActivity);
        MainActivity activity = (MainActivity) launched;
        WebView webView = activity.getBridge().getWebView();
        assertNotNull("Capacitor WebView was not created", webView);

        String hookType = waitForJsValue(webView, "typeof window.__jacosAndroidMediaSmoke", 45_000);
        assertEquals("Android smoke-test hook was not built into the emulator APK", "function", hookType);
        evaluate(webView,
            "window.__jacosAndroidMediaSmokeResult = 'starting'; " +
            "window.__jacosAndroidMediaSmoke(" + JSONObject.quote(localAudioUrl) + ").catch(e => { " +
                "window.__jacosAndroidMediaSmokeResult = 'error: ' + String(e && e.stack || e); " +
            "}); 'started'");
        String smokeResult = waitForJsValue(webView, "window.__jacosAndroidMediaSmokeResult || ''", 30_000);
        assertEquals("NativeAudio failed to start local media: " + smokeResult, "playing", smokeResult);

        String mediaSession = waitForShellContains(
            "dumpsys media_session",
            "JACos Android media smoke test",
            20_000
        );
        assertTrue("MediaSession did not report playing state:\n" + mediaSession, mediaSession.contains("state=3"));
        assertTrue("MediaSession did not publish JACos track metadata:\n" + mediaSession,
            mediaSession.contains("JACos Android media smoke test") && mediaSession.contains("JACos CI"));
        String foregroundService = waitForShellContains(
            "dumpsys activity services com.bufferclick.jacos",
            "ee.forgr.audio.AudioPlaybackService",
            20_000
        );
        assertTrue("Media playback service did not enter the foreground:\n" + foregroundService,
            foregroundService.contains("isForeground=true") || foregroundService.contains("foregroundId="));
        String notification = waitForShellContains(
            "dumpsys notification",
            "JACos Android media smoke test",
            20_000
        );
        assertTrue("Android did not publish the JACos media notification and artist metadata:\n" + notification,
            notification.contains("JACos Android media smoke test") && notification.contains("JACos CI"));

        runShell("input keyevent KEYCODE_HOME");
        SystemClock.sleep(2_000);
        String backgroundSession = waitForShellContains(
            "dumpsys media_session",
            "JACos Android media smoke test",
            15_000
        );
        assertTrue("MediaSession stopped after the app was backgrounded:\n" + backgroundSession,
            backgroundSession.contains("state=3"));
        String backgroundService = waitForShellContains(
            "dumpsys activity services com.bufferclick.jacos",
            "ee.forgr.audio.AudioPlaybackService",
            15_000
        );
        assertTrue("Foreground media service stopped after the app was backgrounded:\n" + backgroundService,
            backgroundService.contains("isForeground=true") || backgroundService.contains("foregroundId="));
        String backgroundNotification = waitForShellContains(
            "dumpsys notification",
            "JACos Android media smoke test",
            15_000
        );
        assertTrue("JACos media notification or artist metadata disappeared after backgrounding:\n" + backgroundNotification,
            backgroundNotification.contains("JACos Android media smoke test") && backgroundNotification.contains("JACos CI"));
    }

    private static String waitForJsValue(WebView webView, String expression, long timeoutMs) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + timeoutMs;
        String value = "";
        while (SystemClock.elapsedRealtime() < deadline) {
            value = decodeJsString(evaluate(webView, expression));
            if (!value.isEmpty() && !"undefined".equals(value) && !"null".equals(value)) {
                if (!"starting".equals(value)) return value;
            }
            SystemClock.sleep(300);
        }
        return value;
    }

    private static String evaluate(WebView webView, String script) throws Exception {
        AtomicReference<String> result = new AtomicReference<>();
        CountDownLatch latch = new CountDownLatch(1);
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() ->
            webView.evaluateJavascript(script, value -> {
                result.set(value);
                latch.countDown();
            })
        );
        assertTrue("Timed out evaluating JACos WebView script", latch.await(10, TimeUnit.SECONDS));
        return result.get();
    }

    private static String decodeJsString(String value) {
        if (value == null) return "";
        try {
            Object parsed = new JSONTokener(value).nextValue();
            return parsed == null ? "" : parsed.toString();
        } catch (Exception ignored) {
            return value;
        }
    }

    private static String waitForShellContains(String command, String expected, long timeoutMs) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + timeoutMs;
        String output = "";
        while (SystemClock.elapsedRealtime() < deadline) {
            output = runShell(command);
            if (output.contains(expected)) return output;
            SystemClock.sleep(500);
        }
        return output;
    }

    private static String runShell(String command) throws Exception {
        ParcelFileDescriptor descriptor = InstrumentationRegistry.getInstrumentation()
            .getUiAutomation()
            .executeShellCommand(command);
        StringBuilder output = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(
            new InputStreamReader(new ParcelFileDescriptor.AutoCloseInputStream(descriptor))
        )) {
            String line;
            while ((line = reader.readLine()) != null) output.append(line).append('\n');
        }
        return output.toString();
    }
}
