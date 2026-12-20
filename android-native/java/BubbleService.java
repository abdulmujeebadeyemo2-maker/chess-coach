/* Chess Coach by Codeda. */
package com.codeda.chesscoach;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.content.SharedPreferences;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;
import java.nio.ByteBuffer;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The floating bubble. Tap it for a small menu: read the screen, use the camera, open the app.
 * Reading the screen keeps one screen capture running (Android allows only one per permission) and
 * grabs the newest picture when you tap.
 */
public class BubbleService extends Service {
    static volatile BubbleService instance;
    static volatile String pendingMode;          // "screen" or "camera": read by BubblePlugin.takePending

    private static final String CHANNEL = "cc_bubble";
    private static final int NOTE_ID = 4101;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    private WindowManager wm;
    private WindowManager.LayoutParams lp;
    private LinearLayout root, menu;
    private ImageView bubble;
    private TextView card;

    private WebView web;                 // hidden page that reads the board and runs the engine
    private boolean webReady;
    private ArrowView arrow;
    private final Runnable analysisTimeout = () -> fallbackToApp("The background reading took too long.");
    private MediaProjection projection;
    private ImageReader reader;
    private VirtualDisplay display;
    private int capW, capH;
    private Image lastImage;
    private final Object imageLock = new Object();

    boolean hasScreen() { return reader != null; }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        instance = this;
        boolean wantScreen = intent != null && intent.hasExtra("data");
        Notification n = notification();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTE_ID, n, wantScreen ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION : ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else if (Build.VERSION.SDK_INT >= 29 && wantScreen) {
            startForeground(NOTE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        } else {
            startForeground(NOTE_ID, n);
        }
        if (root == null) buildBubble();
        if (wantScreen && projection == null) {
            try {
                Intent data = intent.getParcelableExtra("data");
                setupProjection(intent.getIntExtra("code", 0), data);
            } catch (Exception e) {
                toast("Screen reading could not start: " + e.getMessage());
            }
        }
        return START_NOT_STICKY;
    }

    private Notification notification() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Chess Coach bubble", NotificationManager.IMPORTANCE_LOW));
        }
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        return b.setSmallIcon(R.drawable.ic_stat_signal)
                .setContentTitle("Chess Coach bubble is on")
                .setContentText("Tap the bubble to read the screen or use the camera.")
                .setContentIntent(pi)
                .setOngoing(true)
                .build();
    }

    /* ---------------- the bubble ---------------- */

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private TextView pill(String text, View.OnClickListener click) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(Color.WHITE);
        t.setTextSize(14);
        t.setPadding(dp(14), dp(9), dp(14), dp(9));
        GradientDrawable g = new GradientDrawable();
        g.setColor(Color.parseColor("#141F33"));
        g.setStroke(dp(1), Color.parseColor("#3B82F6"));
        g.setCornerRadius(dp(18));
        t.setBackground(g);
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        p.topMargin = dp(6);
        t.setLayoutParams(p);
        t.setOnClickListener(click);
        return t;
    }

    private void buildBubble() {
        wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);

        bubble = new ImageView(this);
        bubble.setImageResource(R.drawable.ic_mark);
        bubble.setPadding(dp(12), dp(14), dp(12), dp(14));
        GradientDrawable ring = new GradientDrawable();
        ring.setShape(GradientDrawable.OVAL);
        ring.setColor(Color.parseColor("#0B1320"));
        ring.setStroke(dp(2), Color.parseColor("#3B82F6"));
        bubble.setBackground(ring);
        root.addView(bubble, new LinearLayout.LayoutParams(dp(58), dp(58)));

        menu = new LinearLayout(this);
        menu.setOrientation(LinearLayout.VERTICAL);
        menu.setVisibility(View.GONE);
        menu.addView(pill("Read screen", v -> { hideMenu(); captureScreen("read"); }));
        menu.addView(pill("Use camera", v -> { hideMenu(); pendingMode = "camera"; openApp(); }));
        menu.addView(pill("Open app", v -> { hideMenu(); openApp(); }));
        menu.addView(pill("Stop bubble", v -> stopSelf()));
        root.addView(menu);

        card = new TextView(this);
        card.setTextColor(Color.WHITE);
        card.setTextSize(14);
        card.setMaxWidth(dp(260));
        card.setPadding(dp(12), dp(10), dp(12), dp(10));
        GradientDrawable cg = new GradientDrawable();
        cg.setColor(Color.parseColor("#141F33"));
        cg.setStroke(dp(1), Color.parseColor("#25344D"));
        cg.setCornerRadius(dp(12));
        card.setBackground(cg);
        card.setVisibility(View.GONE);
        card.setOnClickListener(v -> { card.setVisibility(View.GONE); openApp(); });
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        cp.topMargin = dp(6);
        root.addView(card, cp);

        int type = Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
        lp = new WindowManager.LayoutParams(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
                type, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        lp.x = dp(8);
        lp.y = dp(220);

        bubble.setOnTouchListener(new View.OnTouchListener() {
            int startX, startY; float touchX, touchY; boolean moved;
            @Override public boolean onTouch(View v, MotionEvent e) {
                switch (e.getAction()) {
                    case MotionEvent.ACTION_DOWN:
                        startX = lp.x; startY = lp.y; touchX = e.getRawX(); touchY = e.getRawY(); moved = false; return true;
                    case MotionEvent.ACTION_MOVE: {
                        float dx = e.getRawX() - touchX, dy = e.getRawY() - touchY;
                        if (Math.abs(dx) > dp(8) || Math.abs(dy) > dp(8)) moved = true;
                        if (moved) { lp.x = startX + Math.round(dx); lp.y = startY + Math.round(dy); wm.updateViewLayout(root, lp); }
                        return true;
                    }
                    case MotionEvent.ACTION_UP:
                        if (!moved) toggleMenu();
                        return true;
                }
                return false;
            }
        });
        wm.addView(root, lp);
        buildWeb();
    }

    /* ---------------- hidden page: reads the board and runs the engine ---------------- */

    private void buildWeb() {
        web = new WebView(getApplicationContext());
        WebSettings st = web.getSettings();
        st.setJavaScriptEnabled(true);
        st.setDomStorageEnabled(true);
        st.setAllowFileAccess(false);
        web.addJavascriptInterface(new Bridge(), "Android");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if ("cc.local".equals(request.getUrl().getHost())) return serve(request.getUrl().getPath());
                return null;
            }
        });
        web.setAlpha(0.01f);
        root.addView(web, new LinearLayout.LayoutParams(1, 1));
        web.loadUrl("https://cc.local/headless.html");
    }

    private static final Map<String, String> MIME = new HashMap<>();
    static {
        MIME.put("html", "text/html"); MIME.put("js", "text/javascript"); MIME.put("css", "text/css");
        MIME.put("json", "application/json"); MIME.put("wasm", "application/wasm"); MIME.put("svg", "image/svg+xml");
        MIME.put("jpg", "image/jpeg"); MIME.put("png", "image/png"); MIME.put("woff2", "font/woff2");
    }

    private WebResourceResponse serve(String path) {
        try {
            if (path == null || path.equals("/")) path = "/headless.html";
            InputStream in;
            String ext = path.contains(".") ? path.substring(path.lastIndexOf('.') + 1).toLowerCase() : "";
            if (path.equals("/shot.jpg")) in = new java.io.FileInputStream(new File(getCacheDir(), "screen.jpg"));
            else in = getAssets().open("public" + path);
            String type = MIME.containsKey(ext) ? MIME.get(ext) : "application/octet-stream";
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            return new WebResourceResponse(type, "UTF-8", 200, "OK", headers, in);
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", new HashMap<String, String>(), new java.io.ByteArrayInputStream(new byte[0]));
        }
    }

    /** The hidden page talks to the service through this (these methods run on a background thread). */
    private class Bridge {
        @JavascriptInterface public String getProfile(String key) {
            SharedPreferences p = getSharedPreferences("cc", Context.MODE_PRIVATE);
            return p.getString("profile_" + key, "");
        }
        @JavascriptInterface public void ready() { webReady = true; }
        @JavascriptInterface public void onResult(String json) { main.post(() -> handleResult(json)); }
    }

    private void handleResult(String json) {
        main.removeCallbacks(analysisTimeout);
        try {
            JSONObject o = new JSONObject(json);
            String err = o.optString("error", "");
            if (err.isEmpty()) {
                showText(o.getString("text") + "\nTap here to open the app.");
                JSONObject a = o.getJSONObject("arrow");
                showArrow((float) a.getDouble("x1"), (float) a.getDouble("y1"), (float) a.getDouble("x2"), (float) a.getDouble("y2"));
            } else if (err.equals("teach")) {
                showText("Could not read the board. Open the app to scan it by hand.");
            } else {
                String why = err.equals("noboard") ? "I could not find the board." : err.equals("unreadable") ? "I could not read the pieces." : err.equals("invalid") ? "The position I read is not valid." : "Something went wrong (" + err + ").";
                fallbackToApp(why);
            }
        } catch (Exception e) {
            fallbackToApp("Could not understand the result.");
        }
    }

    /** If reading in the background fails, hand the picture to the app so you can fix the squares. */
    private void fallbackToApp(String why) {
        main.removeCallbacks(analysisTimeout);
        toast(why + " Opening Chess Coach.");
        pendingMode = "screen";
        openApp();
    }

    /* ---------------- arrow drawn over the screen ---------------- */

    private class ArrowView extends View {
        float x1, y1, x2, y2;
        final Paint line = new Paint(Paint.ANTI_ALIAS_FLAG), fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        ArrowView(Context c) {
            super(c);
            line.setColor(Color.argb(210, 34, 197, 94)); line.setStyle(Paint.Style.STROKE); line.setStrokeWidth(dp(9)); line.setStrokeCap(Paint.Cap.ROUND);
            fill.setColor(Color.argb(210, 34, 197, 94)); fill.setStyle(Paint.Style.FILL);
        }
        @Override protected void onDraw(Canvas c) {
            float ax = x1 * getWidth(), ay = y1 * getHeight(), bx = x2 * getWidth(), by = y2 * getHeight();
            float dx = bx - ax, dy = by - ay, len = (float) Math.hypot(dx, dy);
            if (len < 1) return;
            float ux = dx / len, uy = dy / len, head = dp(26);
            float ex = bx - ux * head * 0.6f, ey = by - uy * head * 0.6f;
            c.drawCircle(ax, ay, dp(10), fill);
            c.drawLine(ax, ay, ex, ey, line);
            Path p = new Path();
            p.moveTo(bx, by);
            p.lineTo(ex - uy * head * 0.6f, ey + ux * head * 0.6f);
            p.lineTo(ex + uy * head * 0.6f, ey - ux * head * 0.6f);
            p.close();
            c.drawPath(p, fill);
        }
    }

    private final Runnable hideArrowTask = this::hideArrow;

    private void showArrow(float x1, float y1, float x2, float y2) {
        hideArrow();
        arrow = new ArrowView(this);
        arrow.x1 = x1; arrow.y1 = y1; arrow.x2 = x2; arrow.y2 = y2;
        int type = Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
        WindowManager.LayoutParams ap = new WindowManager.LayoutParams(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        ap.gravity = Gravity.TOP | Gravity.START;
        try { wm.addView(arrow, ap); } catch (Exception e) { arrow = null; return; }
        main.removeCallbacks(hideArrowTask);
        main.postDelayed(hideArrowTask, 12000);
    }

    private void hideArrow() {
        main.removeCallbacks(hideArrowTask);
        if (arrow != null) { try { wm.removeView(arrow); } catch (Exception ignored) { } arrow = null; }
    }

    private void toggleMenu() { menu.setVisibility(menu.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE); card.setVisibility(View.GONE); wm.updateViewLayout(root, lp); }
    private void hideMenu() { menu.setVisibility(View.GONE); wm.updateViewLayout(root, lp); }

    /** Short note next to the bubble, for about 25 seconds. */
    static void showText(String text) {
        final BubbleService s = instance;
        if (s == null || s.card == null) return;
        s.main.post(() -> {
            s.card.setText(text);
            s.card.setVisibility(View.VISIBLE);
            s.menu.setVisibility(View.GONE);
            s.wm.updateViewLayout(s.root, s.lp);
            s.main.removeCallbacks(s.hideCard);
            s.main.postDelayed(s.hideCard, 25000);
        });
    }
    private final Runnable hideCard = () -> { if (card != null && root != null) { card.setVisibility(View.GONE); wm.updateViewLayout(root, lp); } };

    private void openApp() {
        Intent i = new Intent(this, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        startActivity(i);
    }

    private void toast(String s) { main.post(() -> Toast.makeText(getApplicationContext(), s, Toast.LENGTH_LONG).show()); }

    /* ---------------- screen capture ---------------- */

    private void setupProjection(int code, Intent data) {
        MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        projection = mpm.getMediaProjection(code, data);
        projection.registerCallback(new MediaProjection.Callback() {
            @Override public void onStop() { main.post(BubbleService.this::releaseProjection); }
        }, main);

        int w, h;
        if (Build.VERSION.SDK_INT >= 30) {
            Rect b = wm.getMaximumWindowMetrics().getBounds();
            w = b.width(); h = b.height();
        } else {
            DisplayMetrics real = new DisplayMetrics();
            wm.getDefaultDisplay().getRealMetrics(real);
            w = real.widthPixels; h = real.heightPixels;
        }
        float k = Math.min(1f, 1600f / Math.max(w, h));
        capW = Math.max(2, Math.round(w * k)); capH = Math.max(2, Math.round(h * k));
        reader = ImageReader.newInstance(capW, capH, PixelFormat.RGBA_8888, 3);
        reader.setOnImageAvailableListener(r -> {
            Image img = null;
            try { img = r.acquireLatestImage(); } catch (Exception ignored) { }
            if (img == null) return;
            synchronized (imageLock) {
                if (lastImage != null) lastImage.close();
                lastImage = img;
            }
        }, main);
        display = projection.createVirtualDisplay("chesscoach", capW, capH, getResources().getDisplayMetrics().densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader.getSurface(), null, main);
    }

    private void releaseProjection() {
        synchronized (imageLock) { if (lastImage != null) { lastImage.close(); lastImage = null; } }
        if (display != null) { display.release(); display = null; }
        if (reader != null) { reader.close(); reader = null; }
        if (projection != null) { projection.stop(); projection = null; }
    }

    /** Hide the bubble and its menu, let the screen settle, then take the newest picture of the screen. */
    private void captureScreen(String mode) {
        hideArrow();
        if (reader == null) { toast("Screen reading is off. Open Chess Coach and start the bubble with screen access."); return; }
        root.setVisibility(View.INVISIBLE);
        // The screen only sends a new picture when something changes. Hiding the bubble is a change,
        // but it takes a moment to show up, so wait before taking the newest picture.
        main.postDelayed(() -> grabFrame(0, mode), 450);
    }

    private void grabFrame(int tries, String mode) {
        final Image img;
        synchronized (imageLock) { img = lastImage; lastImage = null; }   // we own it now
        if (img == null && tries < 6) { main.postDelayed(() -> grabFrame(tries + 1, mode), 150); return; }
        root.setVisibility(View.VISIBLE);
        if (img == null) { toast("Could not get a picture of the screen. Try again."); return; }
        worker.execute(() -> {
            try {
                Image.Plane p = img.getPlanes()[0];
                ByteBuffer buf = p.getBuffer();
                int pixelStride = p.getPixelStride(), rowStride = p.getRowStride();
                Bitmap padded = Bitmap.createBitmap(rowStride / pixelStride, img.getHeight(), Bitmap.Config.ARGB_8888);
                padded.copyPixelsFromBuffer(buf);
                Bitmap shot = Bitmap.createBitmap(padded, 0, 0, img.getWidth(), img.getHeight());
                File f = new File(getCacheDir(), "screen.jpg");
                try (FileOutputStream out = new FileOutputStream(f)) { shot.compress(Bitmap.CompressFormat.JPEG, 90, out); }
                main.post(() -> afterCapture(mode));
            } catch (Exception e) {
                toast("Could not save the screen picture: " + e.getMessage());
            } finally {
                img.close();
            }
        });
    }

    /** Read: analyse in the hidden page and show the answer beside the bubble. Learn: open the app to teach it. */
    private void afterCapture(String mode) {
        if (mode.equals("read") && web != null && webReady) {
            int depth = 14;
            try {
                String d = getSharedPreferences("cc", Context.MODE_PRIVATE).getString("profile_depth", "");
                if (!d.isEmpty()) depth = Math.max(8, Math.min(30, Integer.parseInt(d.trim())));
            } catch (Exception ignored) { }
            // deeper search takes longer, so wait longer before giving up (30 s up to depth 14, then +15 s per level)
            long wait = 30000L + Math.max(0, depth - 14) * 15000L;
            showText("Reading the board... (depth " + depth + ")");
            main.removeCallbacks(analysisTimeout);
            main.postDelayed(analysisTimeout, wait);
            web.evaluateJavascript("window.analyse(" + depth + ")", null);
        } else {
            pendingMode = mode.equals("teach") ? "teach" : "screen";
            openApp();
        }
    }

    @Override
    public void onDestroy() {
        hideArrow();
        if (web != null) {
            if (web.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) web.getParent()).removeView(web);
            web.destroy(); web = null;
        }
        instance = null;
        main.removeCallbacksAndMessages(null);
        releaseProjection();
        if (root != null) { try { wm.removeView(root); } catch (Exception ignored) { } root = null; }
        worker.shutdown();
        super.onDestroy();
    }
}
