package app.nirvana.genesis.settings.screens;

import android.view.View;
import app.nirvana.genesis.R;
import app.nirvana.genesis.settings.Controls;
import app.nirvana.genesis.settings.Kit;
import app.nirvana.genesis.settings.Route;
import app.nirvana.genesis.settings.Screen;

/** The first-run Welcome (modal). A placeholder until the Welcome screen is written. */
public final class WelcomeScreens {
    private WelcomeScreens() {}

    public static View welcome(Screen ctx, Route route) {
        Runnable done = () -> {
            ctx.previews.setWelcomed(true);
            ctx.back();
        };
        Kit.Page page = new Kit.Page(ctx.context, Kit.flowBar(ctx.context, null, null, "Skip", done));
        page.add(Kit.empty(ctx.context, R.drawable.ns_grid, "Your websites, as apps you design",
            "Genesis runs applets: phone screens built on the sites you already use. Nirvana Settings manages them.", null, null));
        page.add(Controls.block(ctx.context, Controls.primary(ctx.context, "Get started", done), 8));
        return page.root;
    }
}
