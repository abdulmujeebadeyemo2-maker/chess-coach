/* Chess Coach by Codeda. */
package com.codeda.chesscoach;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.provider.Settings;
import android.util.Base64;

import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;

/** Lets the web part of the app control the floating bubble. */
@CapacitorPlugin(name = "ChessBubble")
public class BubblePlugin extends Plugin {
    private static BubblePlugin instance;

    @Override
    public void load() { instance = this; }

    /** Called by MainActivity when the bubble opens the app. */
    static void ping() {
        if (instance != null) instance.notifyListeners("bubbleAction", new JSObject());
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject o = new JSObject();
        o.put("overlay", Settings.canDrawOverlays(getContext()));
        o.put("running", BubbleService.instance != null);
        o.put("screen", BubbleService.instance != null && BubbleService.instance.hasScreen());
        call.resolve(o);
    }

    /** Opens Android's "Display over other apps" page for this app. */
    @PluginMethod
    public void requestOverlay(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getContext().getPackageName()));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    /** Starts the bubble. With screen=true Android first asks permission to capture the screen. */
    @PluginMethod
    public void start(PluginCall call) {
        if (!Settings.canDrawOverlays(getContext())) { call.reject("overlay"); return; }
        Boolean screen = call.getBoolean("screen", true);
        if (screen == null || !screen) { launch(null, 0); JSObject o = new JSObject(); o.put("screen", false); call.resolve(o); return; }
        MediaProjectionManager m = (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        startActivityForResult(call, m.createScreenCaptureIntent(), "projectionResult");
    }

    @ActivityCallback
    private void projectionResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject o = new JSObject();
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            launch(result.getData(), result.getResultCode());
            o.put("screen", true);
        } else {
            launch(null, 0);      // still start the bubble, camera only
            o.put("screen", false);
        }
        call.resolve(o);
    }

    private void launch(Intent projectionData, int code) {
        Context ctx = getContext();
        Intent i = new Intent(ctx, BubbleService.class);
        if (projectionData != null) { i.putExtra("code", code); i.putExtra("data", projectionData); }
        ContextCompat.startForegroundService(ctx, i);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), BubbleService.class));
        call.resolve();
    }

    /** What the bubble wants the app to do now: {mode: "screen" | "camera" | "", image: data URL for screen}. */
    @PluginMethod
    public void takePending(PluginCall call) {
        JSObject o = new JSObject();
        String mode = BubbleService.pendingMode;
        BubbleService.pendingMode = null;
        o.put("mode", mode == null ? "" : mode);
        if ("screen".equals(mode) || "teach".equals(mode) || "fix".equals(mode)) {
            android.content.SharedPreferences sp = getContext().getSharedPreferences("cc", android.content.Context.MODE_PRIVATE);
            o.put("corners", sp.getString("profile_screen", ""));
            o.put("side", sp.getString("profile_side", ""));
            File f = new File(getContext().getCacheDir(), "screen.jpg");
            if (f.exists()) {
                try (FileInputStream in = new FileInputStream(f); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    o.put("image", "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
                } catch (Exception e) {
                    o.put("error", String.valueOf(e.getMessage()));
                }
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
        call.resolve(o);
    }

    /** Boards saved by the bubble (answers and thumbs-up), one JSON text per line. */
    @PluginMethod
    public void getSamples(PluginCall call) {
        JSObject o = new JSObject();
        org.json.JSONArray a = new org.json.JSONArray();
        File f = new File(getContext().getFilesDir(), "bubble_samples.jsonl");
        if (f.exists()) {
            try (java.io.BufferedReader br = new java.io.BufferedReader(new java.io.FileReader(f))) {
                String l;
                while ((l = br.readLine()) != null) if (!l.isEmpty()) a.put(l);
            } catch (Exception e) { o.put("error", String.valueOf(e.getMessage())); }
        }
        o.put("lines", a);
        call.resolve(o);
    }

    @PluginMethod
    public void clearSamples(PluginCall call) {
        File f = new File(getContext().getFilesDir(), "bubble_samples.jsonl");
        //noinspection ResultOfMethodCallIgnored
        if (f.exists()) f.delete();
        call.resolve();
    }

    /** Keeps a taught board where the hidden analysis page can read it. */
    @PluginMethod
    public void saveProfile(PluginCall call) {
        String key = call.getString("key", "");
        String json = call.getString("json", "");
        if (key != null && !key.isEmpty() && json != null) {
            getContext().getSharedPreferences("cc", Context.MODE_PRIVATE).edit().putString("profile_" + key, json).apply();
        }
        call.resolve();
    }

    /** Shows a short note next to the bubble (the best move and why). */
    @PluginMethod
    public void showText(PluginCall call) {
        BubbleService.showText(call.getString("text", ""));
        call.resolve();
    }

    /** Sends Chess Coach to the back so the other app is visible again. */
    @PluginMethod
    public void minimise(PluginCall call) {
        getActivity().runOnUiThread(() -> getActivity().moveTaskToBack(true));
        call.resolve();
    }
}
