package app.nirvana.genesis.settings.screens;

import android.view.View;
import app.nirvana.genesis.R;
import app.nirvana.genesis.settings.Kit;
import app.nirvana.genesis.settings.Route;
import app.nirvana.genesis.settings.Screen;

/** The Factory tab. A placeholder home until the Factory screens are written. */
public final class FactoryScreens {
    private FactoryScreens() {}

    public static View home(Screen ctx, Route route) {
        Kit.Page page = new Kit.Page(ctx.context, null);
        page.add(Kit.largeTitle(ctx.context, "Factory"));
        page.add(Kit.empty(ctx.context, R.drawable.ns_branch, "Factory", "Repositories, pull requests and issues come in a later step.",
            "Pull requests", () -> ctx.push(Route.Name.PullRequests)));
        return page.root;
    }
}
