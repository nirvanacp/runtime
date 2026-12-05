package app.nirvana.genesis;

import android.app.Activity;
import android.content.Context;
import android.content.MutableContextWrapper;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.webkit.WebView;

/**
 * One WebView for an applet's own screens, made before the next applet opens, so its foreground
 * skips building one. It is made in the screens' profile with the foreground's settings and has
 * loaded nothing, so the applet that takes it adds its own origin's bridge, start script and
 * files as it would to a new WebView. Until a window takes it, its context is the app, wrapped so
 * the window can become its context then. Phones that are low devices (`GenesisRuntime.lowDevice`)
 * never keep one, nor does any phone with the `warm_ui` switch off. Main thread only.
 */
final class WarmUi {
    /** How long after a window took the last one the next is made, so making it stays clear of that applet's start. */
    private static final long AFTER_TAKE_MS = 5_000;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private static WebView view;
    private static MutableContextWrapper context;
    private static String profile;
    private static boolean waiting;

    private WarmUi() {}

    /** Makes one when the main thread is next idle, unless one is kept or on its way. */
    static void prepare(Context any) {
        if (view != null || waiting || Perf.warmUiOff() || GenesisRuntime.lowDevice(any)) return;
        waiting = true;
        Context app = any.getApplicationContext();
        Looper.myQueue().addIdleHandler(() -> {
            waiting = false;
            if (view == null) make(app);
            return false;
        });
    }

    private static void make(Context app) {
        long start = SystemClock.uptimeMillis();
        WebViewSites site = WebViewSites.ui(app);
        context = new MutableContextWrapper(app);
        view = new WebView(context);
        WebsiteSettings.apply(view, false, site);
        profile = site.profile;
        if (Perf.trace()) Perf.log("warmUi made ms=" + (SystemClock.uptimeMillis() - start));
    }

    /**
     * The kept WebView for `activity`'s foreground in `site`, or null when none is kept for that
     * profile. One kept for another profile is dropped, so it does not hold a WebView for ever.
     * Either way the next one is made a while later.
     */
    static WebView take(Activity activity, WebViewSites site) {
        Context app = activity.getApplicationContext();
        MAIN.postDelayed(() -> prepare(app), AFTER_TAKE_MS);
        if (view != null && !site.profile.equals(profile)) drop();
        if (view == null) return null;
        WebView web = view;
        context.setBaseContext(activity);
        view = null;
        context = null;
        return web;
    }

    /** Memory runs low: the kept WebView goes. The next applet open builds its own, then one is made again. */
    static void drop() {
        if (view == null) return;
        view.destroy();
        view = null;
        context = null;
    }
}
