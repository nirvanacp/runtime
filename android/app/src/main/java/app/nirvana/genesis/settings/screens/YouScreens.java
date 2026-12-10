package app.nirvana.genesis.settings.screens;

import android.view.View;
import app.nirvana.genesis.R;
import app.nirvana.genesis.settings.Brand;
import app.nirvana.genesis.settings.Kit;
import app.nirvana.genesis.settings.Route;
import app.nirvana.genesis.settings.Screen;

/** The You tab. A placeholder home until the You screens are written. */
public final class YouScreens {
    private YouScreens() {}

    public static View home(Screen ctx, Route route) {
        Kit.Page page = new Kit.Page(ctx.context, null);
        page.add(Kit.largeTitle(ctx.context, "You"));
        Kit.Card card = page.card();
        card.add(Kit.nav(ctx.context, R.drawable.ns_cpu, Brand.TILE_RUNTIME, "Runtime", null, () -> ctx.push(Route.Name.Runtime)));
        card.add(Kit.nav(ctx.context, R.drawable.ns_shield, Brand.TILE_SITES, "Sites & permissions", null, () -> ctx.push(Route.Name.Permissions)));
        card.add(Kit.nav(ctx.context, R.drawable.ns_info, Brand.TILE_ABOUT, "About", null, () -> ctx.push(Route.Name.About)));
        page.add(Kit.footer(ctx.context, "The new You home comes in a later step."));
        return page.root;
    }
}
