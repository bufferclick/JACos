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

        String mediaSession = waitForJacosMediaSessionPlaying(20_000);
        String jacosSession = findJacosMediaSession(mediaSession);
        assertTrue("MediaSession did not report active playback speed:\n" + mediaSession,
            mediaSessionIsPlaying(jacosSession) && mediaSessionHasPositiveSpeed(jacosSession));
        assertTrue("MediaSession did not publish JACos track metadata:\n" + jacosSession,
            jacosSession.contains("JACos Android media smoke test") && jacosSession.contains("JACos CI"));
        String foregroundService = waitForShellContains(
            "dumpsys activity services com.bufferclick.jacos",
            "ee.forgr.audio.AudioPlaybackService",
            20_000
        );
        assertTrue("Media playback service did not enter the foreground:\n" + foregroundService,
            foregroundService.contains("isForeground=true") || foregroundService.contains("foregroundId="));
        String notification = waitForShellContains("dumpsys notification", "id=1001", 20_000);
        assertTrue("Android did not publish JACos media controls:\n" + notification,
            notificationHasMediaControls(notification));

        runShell("input keyevent KEYCODE_HOME");
        SystemClock.sleep(2_000);
        String backgroundSession = waitForJacosMediaSessionPlaying(15_000);
        String backgroundJacosSession = findJacosMediaSession(backgroundSession);
        assertTrue("MediaSession stopped or lost its active playback speed after backgrounding:\n" + backgroundSession,
            mediaSessionIsPlaying(backgroundJacosSession) && mediaSessionHasPositiveSpeed(backgroundJacosSession));
        String backgroundService = waitForShellContains(
            "dumpsys activity services com.bufferclick.jacos",
            "ee.forgr.audio.AudioPlaybackService",
            15_000
        );
        assertTrue("Foreground media service stopped after the app was backgrounded:\n" + backgroundService,
            backgroundService.contains("isForeground=true") || backgroundService.contains("foregroundId="));
        String backgroundNotification = waitForShellContains("dumpsys notification", "id=1001", 15_000);
        assertTrue("JACos media controls disappeared after backgrounding:\n" + backgroundNotification,
            notificationHasMediaControls(backgroundNotification));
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

    private static String waitForJacosMediaSessionPlaying(long timeoutMs) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + timeoutMs;
        String output = "";
        while (SystemClock.elapsedRealtime() < deadline) {
            output = runShell("dumpsys media_session");
            String session = findJacosMediaSession(output);
            if (
                session.contains("JACos Android media smoke test") &&
                session.contains("JACos CI") &&
                mediaSessionIsPlaying(session) &&
                mediaSessionHasPositiveSpeed(session)
            ) {
                return output;
            }
            SystemClock.sleep(500);
        }
        return output;
    }

    private static String findJacosMediaSession(String dump) {
        String marker = "NativeAudio com.bufferclick.jacos/NativeAudio/";
        int start = dump.indexOf(marker);
        if (start < 0) return "";

        int lineEnd = dump.indexOf('\n', start);
        while (lineEnd >= 0) {
            int nextLine = lineEnd + 1;
            if (dump.startsWith("    ", nextLine) && (nextLine + 4 >= dump.length() || dump.charAt(nextLine + 4) != ' ')) {
                return dump.substring(start, lineEnd);
            }
            lineEnd = dump.indexOf('\n', lineEnd + 1);
        }
        return dump.substring(start);
    }

    private static boolean mediaSessionIsPlaying(String session) {
        return session.contains("state=PLAYING(3)") || session.contains("state=3");
    }

    private static boolean mediaSessionHasPositiveSpeed(String session) {
        int marker = session.indexOf("speed=");
        if (marker < 0) return false;
        int start = marker + "speed=".length();
        int end = start;
        while (end < session.length()) {
            char value = session.charAt(end);
            if (!Character.isDigit(value) && value != '.' && value != '-' && value != '+') break;
            end++;
        }
        try {
            return Double.parseDouble(session.substring(start, end)) > 0.0;
        } catch (NumberFormatException ignored) {
            return false;
        }
    }

    private static boolean notificationHasMediaControls(String notification) {
        return notification.contains("pkg=com.bufferclick.jacos") &&
            notification.contains("native_audio_channel") &&
            notification.contains("android.app.Notification$MediaStyle") &&
            notification.contains("android.mediaSession=Token") &&
            notification.contains("\"Pause\"") &&
            notification.contains("\"Rewind 15 seconds\"") &&
            notification.contains("\"Fast forward 30 seconds\"");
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
