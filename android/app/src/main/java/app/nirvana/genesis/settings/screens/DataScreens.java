package app.nirvana.genesis.settings.screens;

import android.view.View;
import app.nirvana.genesis.R;
import app.nirvana.genesis.settings.Brand;
import app.nirvana.genesis.settings.Kit;
import app.nirvana.genesis.settings.Route;
import app.nirvana.genesis.settings.Screen;

/** The Data tab. A placeholder home until the Data screens are written. */
public final class DataScreens {
    private DataScreens() {}

    public static View home(Screen ctx, Route route) {
        Kit.Page page = new Kit.Page(ctx.context, null);
        page.add(Kit.largeTitle(ctx.context, "Data"));
        Kit.Card card = page.card();
        card.add(Kit.nav(ctx.context, R.drawable.ns_drive, Brand.TILE_STORAGE, "Storage", null, () -> ctx.push(Route.Name.StorageOverview)));
        card.add(Kit.nav(ctx.context, R.drawable.ns_server, Brand.TILE_SERVELETS, "Servelets", null, () -> ctx.push(Route.Name.Servelets)));
        card.add(Kit.nav(ctx.context, R.drawable.ns_pulse, Brand.TILE_LOGS, "Logs & diagnostics", null, () -> ctx.push(Route.Name.Logs)));
        page.add(Kit.footer(ctx.context, "The new Data home comes in a later step."));
        return page.root;
    }
}
