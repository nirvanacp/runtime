package app.nirvana.genesis.settings.screens;

import android.view.View;
import app.nirvana.genesis.R;
import app.nirvana.genesis.settings.Kit;
import app.nirvana.genesis.settings.Route;
import app.nirvana.genesis.settings.Screen;

/** The Assistant tab. A placeholder home until the Assistant screens are written. */
public final class AssistantScreens {
    private AssistantScreens() {}

    public static View home(Screen ctx, Route route) {
        Kit.Page page = new Kit.Page(ctx.context, null);
        page.add(Kit.largeTitle(ctx.context, "Assistant"));
        page.add(Kit.empty(ctx.context, R.drawable.ns_sparkle, "Assistant", "Report a problem or request a feature. Coming in a later step.",
            "Report a problem", () -> ctx.push(Route.of(Route.Name.AssistantDraft))));
        return page.root;
    }
}
