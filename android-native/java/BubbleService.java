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
import android.graphics.BitmapFactory;
import android.graphics.Region;
import android.graphics.RectF;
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
import android.widget.FrameLayout;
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

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;
import java.io.FileWriter;
import java.util.ArrayList;
import java.util.List;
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
    private LinearLayout root, menu, card, cMoveRow;
    private ImageView bubble;
    private TextView cMove, cEval, cReason, cFoot;
    private MiniBoard mini;
    private LinearLayout cAsk, cFb;
    private boolean cardIsResult;

    // palette (same navy and blue as the Codeda mark)
    private static final int C_BG = Color.parseColor("#0E1726"), C_EDGE = Color.parseColor("#22314A"), C_BLUE = Color.parseColor("#3B82F6"),
            C_TEXT = Color.parseColor("#F1F5F9"), C_MUTED = Color.parseColor("#93A4BF"), C_GREEN = Color.parseColor("#22C55E"),
            C_RED = Color.parseColor("#EF4444"), C_ROW = Color.parseColor("#162238");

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

    private GradientDrawable rounded(int fill, int stroke, int radiusDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        if (stroke != 0) g.setStroke(dp(1), stroke);
        g.setCornerRadius(dp(radiusDp));
        return g;
    }

    private TextView label(String text, int sizeSp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(text); t.setTextSize(sizeSp); t.setTextColor(color);
        if (bold) t.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        return t;
    }

    /** Small drawn icons for the menu (so nothing depends on which symbols a phone's font has). */
    private class IconView extends View {
        final int kind; final int color; final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        IconView(Context c, int kind, int color) {
            super(c); this.kind = kind; this.color = color;
            p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(dp(2)); p.setStrokeCap(Paint.Cap.ROUND); p.setStrokeJoin(Paint.Join.ROUND);
        }
        @Override protected void onDraw(Canvas c) {
            float w = getWidth(), cx = w / 2, cy = getHeight() / 2, s = w * 0.2f;
            p.setStyle(Paint.Style.FILL); p.setColor(Color.argb(46, Color.red(color), Color.green(color), Color.blue(color)));
            c.drawCircle(cx, cy, w / 2, p);
            p.setStyle(Paint.Style.STROKE); p.setColor(color);
            switch (kind) {
                case 0: {                                   // four corners of a board
                    float e = s * 1.2f, l = s * 0.8f;
                    float[][] pts = {{-1, -1}, {1, -1}, {1, 1}, {-1, 1}};
                    for (float[] q : pts) {
                        float x = cx + q[0] * e, y = cy + q[1] * e;
                        c.drawLine(x, y, x - q[0] * l, y, p); c.drawLine(x, y, x, y - q[1] * l, p);
                    }
                    break;
                }
                case 1: {                                   // quick (bolt)
                    Path b = new Path();
                    b.moveTo(cx + s * 0.3f, cy - s * 1.3f); b.lineTo(cx - s * 0.7f, cy + s * 0.2f); b.lineTo(cx, cy + s * 0.2f);
                    b.lineTo(cx - s * 0.3f, cy + s * 1.3f); b.lineTo(cx + s * 0.7f, cy - s * 0.2f); b.lineTo(cx, cy - s * 0.2f); b.close();
                    c.drawPath(b, p);
                    break;
                }
                case 2:                                     // camera
                    c.drawRoundRect(new RectF(cx - s * 1.3f, cy - s * 0.8f, cx + s * 1.3f, cy + s * 1.0f), dp(3), dp(3), p);
                    c.drawCircle(cx, cy + s * 0.1f, s * 0.5f, p);
                    break;
                case 3:                                     // open (arrow up and right)
                    c.drawLine(cx - s, cy + s, cx + s, cy - s, p);
                    c.drawLine(cx + s * 0.1f, cy - s, cx + s, cy - s, p); c.drawLine(cx + s, cy - s, cx + s, cy - s * 0.1f, p);
                    break;
                default:                                    // stop (cross)
                    c.drawLine(cx - s, cy - s, cx + s, cy + s, p); c.drawLine(cx + s, cy - s, cx - s, cy + s, p);
            }
        }
    }

    private View menuRow(int icon, int color, String title, String sub, View.OnClickListener click, boolean divider) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(14), dp(10), dp(16), dp(10));
        row.addView(new IconView(this, icon, color), new LinearLayout.LayoutParams(dp(38), dp(38)));
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.addView(label(title, 15, icon == 4 ? C_RED : C_TEXT, true));
        if (sub != null) col.addView(label(sub, 12, C_MUTED, false));
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        cp.leftMargin = dp(12);
        row.addView(col, cp);
        row.setOnClickListener(click);
        row.setOnTouchListener((v, e) -> { if (e.getAction() == MotionEvent.ACTION_DOWN) v.setBackgroundColor(C_ROW); else if (e.getAction() == MotionEvent.ACTION_UP || e.getAction() == MotionEvent.ACTION_CANCEL) v.setBackgroundColor(Color.TRANSPARENT); return false; });
        return row;
    }

    private LinearLayout header(boolean withClose) {
        LinearLayout h = new LinearLayout(this);
        h.setOrientation(LinearLayout.HORIZONTAL);
        h.setGravity(Gravity.CENTER_VERTICAL);
        ImageView mark = new ImageView(this);
        mark.setImageResource(R.drawable.ic_mark);
        h.addView(mark, new LinearLayout.LayoutParams(dp(20), dp(20)));
        TextView t = label("Chess Coach", 12, C_MUTED, true);
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        tp.leftMargin = dp(8);
        h.addView(t, tp);
        if (withClose) {
            TextView x = label("\u00D7", 22, C_MUTED, false);
            x.setPadding(dp(10), 0, 0, 0);
            x.setOnClickListener(v -> hideCard.run());
            h.addView(x);
        }
        return h;
    }

    /** The board as the reader understood it, with the move drawn on it, so a wrong read is easy to spot. */
    private class MiniBoard extends View {
        String[] grid; boolean[] unsure = new boolean[64]; int[] mv; final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        MiniBoard(Context c) { super(c); }
        void clear() { grid = null; invalidate(); }
        void set(JSONObject o) throws Exception {
            JSONArray g = o.getJSONArray("grid"); grid = new String[8];
            for (int i = 0; i < 8; i++) grid[i] = g.getString(i);
            unsure = new boolean[64];
            JSONArray u = o.optJSONArray("unsureSq");
            if (u != null) for (int i = 0; i < u.length(); i++) unsure[u.getInt(i)] = true;
            JSONArray m = o.optJSONArray("mv");
            mv = m != null && m.length() == 4 ? new int[]{m.getInt(0), m.getInt(1), m.getInt(2), m.getInt(3)} : null;
            invalidate();
        }
        @Override protected void onDraw(Canvas c) {
            if (grid == null) return;
            float s = getWidth() / 8f;
            p.setStyle(Paint.Style.FILL);
            for (int r = 0; r < 8; r++) for (int k = 0; k < 8; k++) {
                p.setColor(((r + k) % 2 == 0) ? Color.parseColor("#DFE7F3") : Color.parseColor("#5D82B5"));
                c.drawRect(k * s, r * s, (k + 1) * s, (r + 1) * s, p);
                if (unsure[r * 8 + k]) { p.setColor(Color.argb(150, 245, 158, 11)); c.drawRect(k * s, r * s, (k + 1) * s, (r + 1) * s, p); }
            }
            String glyphs = "KQRBNP";
            String[] white = {"\u2654", "\u2655", "\u2656", "\u2657", "\u2658", "\u2659"}, black = {"\u265A", "\u265B", "\u265C", "\u265D", "\u265E", "\u265F"};
            p.setTextAlign(Paint.Align.CENTER); p.setTextSize(s * 0.95f);
            for (int r = 0; r < 8; r++) for (int k = 0; k < 8; k++) {
                char ch = grid[r].charAt(k);
                if (ch == '.') continue;
                int i = glyphs.indexOf(Character.toUpperCase(ch));
                if (i < 0) continue;
                boolean w = Character.isUpperCase(ch);
                float x = (k + 0.5f) * s, y = (r + 0.5f) * s + s * 0.32f;
                p.setStyle(Paint.Style.FILL); p.setColor(w ? Color.WHITE : Color.parseColor("#111827"));
                c.drawText(black[i], x, y, p);                    // filled glyph, coloured for the side
                p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(s * 0.06f); p.setColor(Color.parseColor("#0B1320"));
                c.drawText(white[i], x, y, p);                    // thin outline so white pieces show on light squares
            }
            if (mv != null) {
                p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(s * 0.22f); p.setStrokeCap(Paint.Cap.ROUND); p.setColor(Color.argb(210, 34, 197, 94));
                c.drawLine((mv[1] + 0.5f) * s, (mv[0] + 0.5f) * s, (mv[3] + 0.5f) * s, (mv[2] + 0.5f) * s, p);
                p.setStyle(Paint.Style.FILL); c.drawCircle((mv[3] + 0.5f) * s, (mv[2] + 0.5f) * s, s * 0.22f, p);
            }
        }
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
        ring.setStroke(dp(2), C_BLUE);
        bubble.setBackground(ring);
        if (Build.VERSION.SDK_INT >= 21) bubble.setElevation(dp(6));
        root.addView(bubble, new LinearLayout.LayoutParams(dp(58), dp(58)));

        // the menu: one dark panel, a row for each choice
        menu = new LinearLayout(this);
        menu.setOrientation(LinearLayout.VERTICAL);
        menu.setBackground(rounded(C_BG, C_EDGE, 20));
        menu.setPadding(0, dp(12), 0, dp(6));
        menu.setVisibility(View.GONE);
        LinearLayout mh = header(false);
        mh.setPadding(dp(16), 0, dp(16), dp(8));
        menu.addView(mh);
        menu.addView(menuRow(0, C_BLUE, "Mark board and read", "Drag the four corners, then read", v -> { hideMenu(); captureScreen("pick"); }, true));
        menu.addView(menuRow(1, C_GREEN, "Read same spot", "Uses the corners you marked", v -> { hideMenu(); captureScreen("read"); }, true));
        menu.addView(menuRow(2, Color.parseColor("#F59E0B"), "Use camera", "Point at a real board", v -> { hideMenu(); pendingMode = "camera"; openApp(); }, true));
        menu.addView(menuRow(3, Color.parseColor("#A78BFA"), "Open app", null, v -> { hideMenu(); openApp(); }, true));
        menu.addView(menuRow(4, C_RED, "Stop bubble", null, v -> stopSelf(), false));
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(dp(262), LinearLayout.LayoutParams.WRAP_CONTENT);
        mp.topMargin = dp(8);
        root.addView(menu, mp);

        // the answer card: big move, coloured score, one-line reason
        card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(rounded(C_BG, C_EDGE, 20));
        card.setPadding(dp(16), dp(12), dp(16), dp(14));
        card.setVisibility(View.GONE);
        card.addView(header(true));
        cMoveRow = new LinearLayout(this);
        cMoveRow.setOrientation(LinearLayout.HORIZONTAL);
        cMoveRow.setGravity(Gravity.CENTER_VERTICAL);
        mini = new MiniBoard(this);
        cMoveRow.addView(mini, new LinearLayout.LayoutParams(dp(116), dp(116)));
        LinearLayout right = new LinearLayout(this);
        right.setOrientation(LinearLayout.VERTICAL);
        cMove = label("", 30, C_TEXT, true);
        right.addView(cMove);
        cEval = label("", 13, C_GREEN, true);
        cEval.setPadding(dp(10), dp(3), dp(10), dp(3));
        LinearLayout.LayoutParams ep = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        ep.topMargin = dp(4);
        right.addView(cEval, ep);
        LinearLayout.LayoutParams rl = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        rl.leftMargin = dp(14);
        cMoveRow.addView(right, rl);
        LinearLayout.LayoutParams mr = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        mr.topMargin = dp(8);
        card.addView(cMoveRow, mr);
        cReason = label("", 14, Color.parseColor("#CBD5E1"), false);
        cReason.setLineSpacing(dp(2), 1f);
        LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        rp.topMargin = dp(4);
        card.addView(cReason, rp);
        cAsk = new LinearLayout(this);
        cAsk.setOrientation(LinearLayout.VERTICAL);
        cAsk.setVisibility(View.GONE);
        LinearLayout.LayoutParams ap = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        ap.topMargin = dp(10);
        card.addView(cAsk, ap);
        cFoot = label("", 11, C_MUTED, false);
        LinearLayout.LayoutParams fp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        fp.topMargin = dp(10);
        card.addView(cFoot, fp);
        cFb = new LinearLayout(this);
        cFb.setOrientation(LinearLayout.HORIZONTAL);
        cFb.setVisibility(View.GONE);
        TextView up = label("Looks right", 13, C_GREEN, true), fix = label("Fix a square", 13, Color.parseColor("#F59E0B"), true);
        for (TextView t : new TextView[]{up, fix}) { t.setGravity(Gravity.CENTER); t.setPadding(0, dp(9), 0, dp(9)); }
        up.setBackground(rounded(Color.argb(36, 34, 197, 94), 0, 12)); fix.setBackground(rounded(Color.argb(36, 245, 158, 11), 0, 12));
        up.setOnClickListener(v -> {
            if (web != null) web.evaluateJavascript("window.feedback('up')", null);
            cFb.setVisibility(View.GONE); cFoot.setText("Thanks. Saved to help the reader learn.");
        });
        fix.setOnClickListener(v -> { card.setVisibility(View.GONE); pendingMode = "fix"; openApp(); });
        cFb.addView(up, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        LinearLayout.LayoutParams fl = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        fl.leftMargin = dp(8);
        cFb.addView(fix, fl);
        LinearLayout.LayoutParams fbp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        fbp.topMargin = dp(10);
        card.addView(cFb, fbp);
        card.setOnClickListener(v -> { if (cardIsResult) { card.setVisibility(View.GONE); pendingMode = "fix"; openApp(); } });
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(dp(290), LinearLayout.LayoutParams.WRAP_CONTENT);
        cp.topMargin = dp(8);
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

    /** Fade a panel in. */
    private void popIn(View v) {
        v.setAlpha(0f); v.setTranslationY(dp(8));
        v.setVisibility(View.VISIBLE);
        v.animate().alpha(1f).translationY(0f).setDuration(170).start();
    }

    /** After a panel opens, slide the whole bubble group back onto the screen if it hangs off an edge. */
    private void keepOnScreen() {
        main.postDelayed(() -> {
            if (root == null) return;
            DisplayMetrics dm = getResources().getDisplayMetrics();
            int w = root.getWidth(), h = root.getHeight(), m = dp(8);
            boolean ch = false;
            if (lp.y + h > dm.heightPixels - m) { lp.y = Math.max(0, dm.heightPixels - m - h); ch = true; }
            if (lp.x + w > dm.widthPixels - m) { lp.x = Math.max(0, dm.widthPixels - m - w); ch = true; }
            if (ch) { try { wm.updateViewLayout(root, lp); } catch (Exception ignored) { } }
        }, 80);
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
        @JavascriptInterface public void sample(final String json) { worker.execute(() -> saveSample(json)); }
        @JavascriptInterface public void onResult(String json) { main.post(() -> handleResult(json)); }
    }

    private void handleResult(String json) {
        try {
            JSONObject o = new JSONObject(json);
            if (o.has("ask")) {                                  // a quick question about a doubtful square
                main.removeCallbacks(analysisTimeout);
                if (o.optBoolean("invalid")) { hideArrow(); showNote("That did not read as a real position. Which of these is right?", "One tap each"); }
                showAsk(o.getJSONArray("ask"));
                return;
            }
            boolean partial = o.optBoolean("partial", false);
            if (!partial) main.removeCallbacks(analysisTimeout);
            String err = o.optString("error", "");
            if (err.isEmpty()) {
                int depth = o.optInt("depth", 0), wanted = o.optInt("wanted", depth), unsure = o.optInt("unsure", 0);
                String foot = partial ? "Depth " + depth + " of " + wanted + "  ·  thinking deeper..." : "Depth " + depth + "  ·  tap to check the board";
                if (unsure > 5) foot += "  ·  not sure about " + unsure + " squares";
                if (unsure > 3 && !partial) foot = "Check the little board: " + unsure + " squares are uncertain  \u00B7  tap to fix in the app";
                int snapped = o.optInt("snapped", 0);
                if (snapped > 0 && !partial) foot = "Used your last position to fix " + snapped + " square" + (snapped == 1 ? "" : "s") + "  \u00B7  " + foot;
                if (!partial) {                                   // remember this position: the next picture of the same game should be it plus a move or two
                    String fen = o.optString("fen", "");
                    if (!fen.isEmpty()) getSharedPreferences("cc", Context.MODE_PRIVATE).edit().putString("profile_last", new JSONObject().put("fen", fen).put("t", System.currentTimeMillis()).toString()).apply();
                }
                showResult(o.getString("san"), o.optString("eval", ""), o.optString("reason", ""), foot, o);
                JSONObject a = o.getJSONObject("arrow");
                showArrow((float) a.getDouble("x1"), (float) a.getDouble("y1"), (float) a.getDouble("x2"), (float) a.getDouble("y2"));
            } else if (err.equals("teach")) {
                showText("Could not read the board. Open the app to scan it by hand.");
            } else {
                String why = err.equals("noboard") ? "I could not find the board. Try Mark board and read." : err.equals("unreadable") ? "I could not read the pieces." : err.equals("invalid") ? "The position I read is not valid." : "Something went wrong (" + err + ").";
                fallbackToApp(why);
            }
        } catch (Exception e) {
            fallbackToApp("Could not understand the result.");
        }
    }

    private static String pieceName(String ch) {
        if (ch.equals(".")) return "Empty";
        String[] n = {"king", "queen", "rook", "bishop", "knight", "pawn"};
        int i = "KQRBNP".indexOf(ch.toUpperCase());
        return (Character.isUpperCase(ch.charAt(0)) ? "White " : "Black ") + (i < 0 ? "piece" : n[i]);
    }

    /** One row per doubtful square: a picture of it and its two likeliest answers. */
    private void showAsk(JSONArray list) throws Exception {
        cAsk.removeAllViews();
        TextView t = label("Quick check", 12, Color.parseColor("#F59E0B"), true);
        cAsk.addView(t);
        for (int i = 0; i < list.length(); i++) {
            final JSONObject q = list.getJSONObject(i);
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            rp.topMargin = dp(8);
            ImageView iv = new ImageView(this);
            try {
                String d = q.getString("img"); byte[] b = android.util.Base64.decode(d.substring(d.indexOf(',') + 1), android.util.Base64.DEFAULT);
                iv.setImageBitmap(BitmapFactory.decodeByteArray(b, 0, b.length));
            } catch (Exception ignored) { }
            iv.setBackground(rounded(C_ROW, C_EDGE, 10));
            row.addView(iv, new LinearLayout.LayoutParams(dp(56), dp(56)));
            JSONArray opts = q.getJSONArray("opts");
            for (int k = 0; k < 2; k++) {
                final String ch = opts.getString(k);
                TextView b = label(pieceName(ch), 13, C_TEXT, true);
                b.setGravity(Gravity.CENTER);
                b.setPadding(dp(4), dp(14), dp(4), dp(14));
                b.setBackground(rounded(C_ROW, k == 0 ? C_EDGE : C_BLUE, 12));
                final int rr = q.getInt("r"), cc = q.getInt("c");
                b.setOnClickListener(v -> {
                    if (web != null) web.evaluateJavascript("window.answer(" + rr + "," + cc + ",'" + ch + "')", null);
                    cAsk.removeAllViews(); cAsk.setVisibility(View.GONE);
                    cFoot.setText("Updating..."); cFoot.setVisibility(View.VISIBLE);
                });
                LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
                bp.leftMargin = dp(8);
                row.addView(b, bp);
            }
            cAsk.addView(row, rp);
        }
        cAsk.setVisibility(View.VISIBLE);
        cFb.setVisibility(View.GONE);
        revealCard();
    }

    /** Boards you confirmed or answered about, kept on the phone until you share them from the app. */
    private synchronized void saveSample(String json) {
        try {
            File f = new File(getFilesDir(), "bubble_samples.jsonl");
            List<String> lines = new ArrayList<>();
            if (f.exists()) try (BufferedReader br = new BufferedReader(new FileReader(f))) { String l; while ((l = br.readLine()) != null) if (!l.isEmpty()) lines.add(l); }
            lines.add(json.replace("\n", " ").replace("\r", " "));
            while (lines.size() > 100) lines.remove(0);
            try (FileWriter w = new FileWriter(f, false)) { for (String l : lines) { w.write(l); w.write("\n"); } }
        } catch (Exception ignored) { }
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

    private void toggleMenu() {
        card.setVisibility(View.GONE);
        if (menu.getVisibility() == View.VISIBLE) { menu.setVisibility(View.GONE); wm.updateViewLayout(root, lp); return; }
        popIn(menu); wm.updateViewLayout(root, lp); keepOnScreen();
    }
    private void hideMenu() { menu.setVisibility(View.GONE); wm.updateViewLayout(root, lp); }

    private void revealCard() {
        menu.setVisibility(View.GONE);
        if (card.getVisibility() != View.VISIBLE) popIn(card);
        wm.updateViewLayout(root, lp); keepOnScreen();
        main.removeCallbacks(hideCard);
        main.postDelayed(hideCard, 25000);
    }

    /** The answer: a big move, a coloured score chip and one line of why. */
    private void showResult(String move, String eval, String reason, String foot, JSONObject o) {
        if (card == null) return;
        try { mini.set(o); } catch (Exception ignored) { mini.clear(); }
        cardIsResult = true;
        cMoveRow.setVisibility(View.VISIBLE);
        cMove.setText(move);
        int col = eval.startsWith("-") ? C_RED : (eval.equals("+0.0") || eval.isEmpty()) ? C_MUTED : C_GREEN;
        cEval.setText(eval); cEval.setTextColor(col);
        cEval.setBackground(rounded(Color.argb(40, Color.red(col), Color.green(col), Color.blue(col)), 0, 12));
        cEval.setVisibility(eval.isEmpty() ? View.GONE : View.VISIBLE);
        cReason.setText(reason); cReason.setVisibility(reason.isEmpty() ? View.GONE : View.VISIBLE);
        cFoot.setText(foot); cAsk.removeAllViews(); cAsk.setVisibility(View.GONE);
        cFb.setVisibility(foot.startsWith("Depth") && foot.contains("thinking deeper") ? View.GONE : View.VISIBLE);
        revealCard();
    }

    /** A plain note in the same card (progress and short messages). */
    private void showNote(String text, String foot) {
        if (card == null) return;
        cardIsResult = false;
        cMoveRow.setVisibility(View.GONE);
        cReason.setText(text); cReason.setVisibility(View.VISIBLE);
        cFoot.setText(foot == null ? "" : foot); cFoot.setVisibility(foot == null ? View.GONE : View.VISIBLE);
        cAsk.removeAllViews(); cAsk.setVisibility(View.GONE); cFb.setVisibility(View.GONE);
        revealCard();
    }

    /** Short note next to the bubble, for about 25 seconds (also used by the app). */
    static void showText(String text) {
        final BubbleService s = instance;
        if (s == null || s.card == null) return;
        s.main.post(() -> s.showNote(text, null));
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

    /** pick: mark the corners first. read: use the saved corners (or ask for them if none are saved). */
    private void afterCapture(String mode) {
        if (mode.equals("pick") || mode.equals("read")) {
            if (web == null || !webReady) { toast("The reader is still starting. Try again in a moment."); return; }
            if (mode.equals("pick") || savedCorners() == null) openPicker(); else startAnalysis();
        } else {
            pendingMode = "screen";
            openApp();
        }
    }

    private void startAnalysis() {
        int depth = 14;
        try {
            String d = getSharedPreferences("cc", Context.MODE_PRIVATE).getString("profile_depth", "");
            if (!d.isEmpty()) depth = Math.max(8, Math.min(30, Integer.parseInt(d.trim())));
        } catch (Exception ignored) { }
        // deeper search takes longer, so wait longer before giving up (30 s up to depth 14, then +15 s per level)
        long wait = 30000L + Math.max(0, depth - 14) * 15000L;
        showNote("Reading the board...", "Depth " + depth);
        main.removeCallbacks(analysisTimeout);
        main.postDelayed(analysisTimeout, wait);
        web.evaluateJavascript("window.analyse(" + depth + ")", null);
    }

    /* ---------------- marking the four corners ---------------- */

    /** Saved corners as {x,y} fractions of the screen picture (top-left, top-right, bottom-right, bottom-left), or null. */
    private float[] savedCorners() {
        try {
            String j = getSharedPreferences("cc", Context.MODE_PRIVATE).getString("profile_screen", "");
            if (j.isEmpty()) return null;
            JSONArray a = new JSONObject(j).getJSONArray("corners");
            if (a.length() != 4) return null;
            float[] f = new float[8];
            for (int i = 0; i < 4; i++) { f[i * 2] = (float) a.getJSONObject(i).getDouble("x"); f[i * 2 + 1] = (float) a.getJSONObject(i).getDouble("y"); }
            return f;
        } catch (Exception e) { return null; }
    }

    private void saveCorners(float[] f) {
        try {
            JSONArray a = new JSONArray();
            for (int i = 0; i < 4; i++) a.put(new JSONObject().put("x", f[i * 2]).put("y", f[i * 2 + 1]));
            getSharedPreferences("cc", Context.MODE_PRIVATE).edit().putString("profile_screen", new JSONObject().put("corners", a).toString()).apply();
        } catch (Exception ignored) { }
    }

    private FrameLayout picker;
    private Bitmap pickerBmp;

    /** Four draggable corners over the screen picture, with a magnifier above the finger while you drag. */
    private class CornerView extends View {
        final Bitmap bmp; final float[] f;                  // f = x0,y0,...x3,y3 as fractions of the picture
        int active = -1; float offX, offY, fingerX, fingerY;
        final Paint img = new Paint(Paint.FILTER_BITMAP_FLAG), line = new Paint(Paint.ANTI_ALIAS_FLAG), fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        CornerView(Context c, Bitmap b, float[] start) { super(c); bmp = b; f = start.clone(); line.setStyle(Paint.Style.STROKE); }

        float vx(int i) { return f[i * 2] * getWidth(); }
        float vy(int i) { return f[i * 2 + 1] * getHeight(); }
        float[] at(float u, float v) {                       // point inside the quad, u across and v down (0..1)
            float tx = f[0] + (f[2] - f[0]) * u, ty = f[1] + (f[3] - f[1]) * u, bx = f[6] + (f[4] - f[6]) * u, by = f[7] + (f[5] - f[7]) * u;
            return new float[]{(tx + (bx - tx) * v) * getWidth(), (ty + (by - ty) * v) * getHeight()};
        }

        @Override protected void onDraw(Canvas c) {
            int w = getWidth(), h = getHeight();
            c.drawBitmap(bmp, null, new Rect(0, 0, w, h), img);
            Path q = new Path();
            q.moveTo(vx(0), vy(0)); q.lineTo(vx(1), vy(1)); q.lineTo(vx(2), vy(2)); q.lineTo(vx(3), vy(3)); q.close();
            c.save();                                         // dim everything outside the board
            if (Build.VERSION.SDK_INT >= 26) c.clipOutPath(q); else c.clipPath(q, Region.Op.DIFFERENCE);
            c.drawColor(Color.argb(150, 5, 10, 20));
            c.restore();
            line.setStrokeWidth(dp(1)); line.setColor(Color.argb(120, 255, 255, 255));   // the 8 by 8 squares, so you can check they line up
            for (int i = 1; i < 8; i++) {
                float[] a = at(i / 8f, 0), b = at(i / 8f, 1), d = at(0, i / 8f), e = at(1, i / 8f);
                c.drawLine(a[0], a[1], b[0], b[1], line); c.drawLine(d[0], d[1], e[0], e[1], line);
            }
            line.setStrokeWidth(dp(2)); line.setColor(C_BLUE);
            c.drawPath(q, line);
            for (int i = 0; i < 4; i++) {
                float r = dp(i == active ? 16 : 13);
                fill.setStyle(Paint.Style.FILL); fill.setColor(Color.argb(70, 59, 130, 246)); c.drawCircle(vx(i), vy(i), r, fill);
                line.setStrokeWidth(dp(2)); line.setColor(Color.WHITE); c.drawCircle(vx(i), vy(i), r, line);
                fill.setColor(Color.WHITE); c.drawCircle(vx(i), vy(i), dp(2), fill);
            }
            if (active >= 0) drawLoupe(c);
        }

        void drawLoupe(Canvas c) {
            float r = dp(56), x = vx(active), y = vy(active);
            float cx = Math.max(r + dp(8), Math.min(getWidth() - r - dp(8), x));
            float cy = y > dp(210) ? y - dp(110) : y + dp(110);
            float zoom = 3f, half = r / zoom;                 // how much of the screen the loupe shows
            float sx = bmp.getWidth() / (float) getWidth(), sy = bmp.getHeight() / (float) getHeight();
            Path circle = new Path(); circle.addCircle(cx, cy, r, Path.Direction.CW);
            c.save(); c.clipPath(circle);
            fill.setStyle(Paint.Style.FILL); fill.setColor(C_BG); c.drawCircle(cx, cy, r, fill);
            c.drawBitmap(bmp, new Rect(Math.round((x - half) * sx), Math.round((y - half) * sy), Math.round((x + half) * sx), Math.round((y + half) * sy)),
                    new RectF(cx - r, cy - r, cx + r, cy + r), img);
            line.setStrokeWidth(dp(1)); line.setColor(Color.argb(200, 59, 130, 246));
            c.drawLine(cx - r, cy, cx + r, cy, line); c.drawLine(cx, cy - r, cx, cy + r, line);
            c.restore();
            line.setStrokeWidth(dp(3)); line.setColor(Color.WHITE); c.drawCircle(cx, cy, r, line);
        }

        @Override public boolean onTouchEvent(MotionEvent e) {
            float x = e.getX(), y = e.getY();
            switch (e.getAction()) {
                case MotionEvent.ACTION_DOWN: {
                    int best = -1; float bd = dp(90);
                    for (int i = 0; i < 4; i++) { float d = (float) Math.hypot(x - vx(i), y - vy(i)); if (d < bd) { bd = d; best = i; } }
                    active = best;
                    if (active >= 0) { offX = vx(active) - x; offY = vy(active) - y; }
                    invalidate(); return true;
                }
                case MotionEvent.ACTION_MOVE:
                    if (active >= 0) {
                        f[active * 2] = Math.max(0f, Math.min(1f, (x + offX) / getWidth()));
                        f[active * 2 + 1] = Math.max(0f, Math.min(1f, (y + offY) / getHeight()));
                        invalidate();
                    }
                    return true;
                case MotionEvent.ACTION_UP: case MotionEvent.ACTION_CANCEL:
                    active = -1; invalidate(); return true;
            }
            return true;
        }
    }

    private TextView button(String text, boolean primary, View.OnClickListener click) {
        TextView b = label(text, 15, primary ? Color.WHITE : C_TEXT, true);
        b.setGravity(Gravity.CENTER);
        b.setPadding(dp(18), dp(13), dp(18), dp(13));
        b.setBackground(primary ? rounded(C_BLUE, 0, 16) : rounded(C_BG, C_EDGE, 16));
        b.setOnClickListener(click);
        return b;
    }

    private void openPicker() {
        worker.execute(() -> {
            final Bitmap bmp = BitmapFactory.decodeFile(new File(getCacheDir(), "screen.jpg").getAbsolutePath());
            main.post(() -> {
                if (bmp == null || root == null) { toast("Could not open the screen picture."); return; }
                closePicker();
                pickerBmp = bmp;
                float[] start = savedCorners();
                if (start == null) {                           // first time: a square in the upper middle to drag from
                    DisplayMetrics dm = getResources().getDisplayMetrics();
                    float halfW = 0.43f, halfH = halfW * dm.widthPixels / (float) dm.heightPixels, cy = 0.42f;
                    start = new float[]{0.5f - halfW, cy - halfH, 0.5f + halfW, cy - halfH, 0.5f + halfW, cy + halfH, 0.5f - halfW, cy + halfH};
                }
                final CornerView cvw = new CornerView(this, bmp, start);
                picker = new FrameLayout(this);
                picker.addView(cvw, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

                LinearLayout hint = new LinearLayout(this);
                hint.setOrientation(LinearLayout.VERTICAL);
                hint.setBackground(rounded(Color.argb(235, 14, 23, 38), C_EDGE, 18));
                hint.setPadding(dp(16), dp(10), dp(16), dp(10));
                hint.addView(header(false));
                TextView ht = label("Drag each corner onto a corner of the board. The little squares should line up with the real ones.", 13, Color.parseColor("#CBD5E1"), false);
                LinearLayout.LayoutParams hp0 = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                hp0.topMargin = dp(4);
                hint.addView(ht, hp0);
                // which side to give advice for
                final String[] keys = {"", "w", "b"}, names = {"Auto", "White", "Black"};
                final String[] chosen = {getSharedPreferences("cc", Context.MODE_PRIVATE).getString("profile_side", "")};
                final TextView[] seg = new TextView[3];
                LinearLayout segRow = new LinearLayout(this);
                segRow.setOrientation(LinearLayout.HORIZONTAL);
                segRow.setBackground(rounded(Color.parseColor("#0B1320"), C_EDGE, 14));
                segRow.setPadding(dp(3), dp(3), dp(3), dp(3));
                final Runnable paint = () -> { for (int i = 0; i < 3; i++) { boolean on = keys[i].equals(chosen[0]); seg[i].setBackground(on ? rounded(C_BLUE, 0, 11) : rounded(Color.TRANSPARENT, 0, 11)); seg[i].setTextColor(on ? Color.WHITE : C_MUTED); } };
                for (int i = 0; i < 3; i++) {
                    final int k = i;
                    seg[i] = label(names[i], 14, C_MUTED, true);
                    seg[i].setGravity(Gravity.CENTER);
                    seg[i].setPadding(0, dp(8), 0, dp(8));
                    seg[i].setOnClickListener(v -> { chosen[0] = keys[k]; getSharedPreferences("cc", Context.MODE_PRIVATE).edit().putString("profile_side", keys[k]).apply(); paint.run(); });
                    segRow.addView(seg[i], new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
                }
                paint.run();
                TextView sl = label("Give me the best move for:", 13, Color.parseColor("#CBD5E1"), false);
                LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                slp.topMargin = dp(10); slp.bottomMargin = dp(6);
                hint.addView(sl, slp);
                hint.addView(segRow);
                FrameLayout.LayoutParams hp = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP);
                hp.setMargins(dp(14), dp(44), dp(14), 0);
                picker.addView(hint, hp);

                LinearLayout bar = new LinearLayout(this);
                bar.setOrientation(LinearLayout.HORIZONTAL);
                bar.addView(button("Cancel", false, v -> closePicker()), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
                LinearLayout.LayoutParams gp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 2f);
                gp.leftMargin = dp(10);
                bar.addView(button("Read this board", true, v -> { saveCorners(cvw.f); closePicker(); startAnalysis(); }), gp);
                FrameLayout.LayoutParams bp = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM);
                bp.setMargins(dp(14), 0, dp(14), dp(34));
                picker.addView(bar, bp);

                int type = Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
                WindowManager.LayoutParams pp = new WindowManager.LayoutParams(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT, type,
                        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                        PixelFormat.TRANSLUCENT);
                pp.gravity = Gravity.TOP | Gravity.START;
                try { wm.addView(picker, pp); } catch (Exception e) { picker = null; pickerBmp = null; toast("Could not show the corner picker: " + e.getMessage()); return; }
                root.setVisibility(View.INVISIBLE);
            });
        });
    }

    private void closePicker() {
        if (picker != null) { try { wm.removeView(picker); } catch (Exception ignored) { } picker = null; }
        if (pickerBmp != null) { pickerBmp.recycle(); pickerBmp = null; }
        if (root != null) root.setVisibility(View.VISIBLE);
    }

    @Override
    public void onDestroy() {
        hideArrow();
        closePicker();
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
