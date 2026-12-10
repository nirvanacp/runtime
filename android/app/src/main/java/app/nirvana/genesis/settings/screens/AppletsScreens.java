package app.nirvana.genesis.settings.screens;

import android.view.View;
import app.nirvana.genesis.R;
import app.nirvana.genesis.settings.Kit;
import app.nirvana.genesis.settings.Route;
import app.nirvana.genesis.settings.Screen;
import app.nirvana.genesis.settings.data.Copy;
import app.nirvana.genesis.settings.data.Models.Applet;
import java.util.List;

/** The Applets tab. A placeholder home until the Applets screens are written. */
public final class AppletsScreens {
    private AppletsScreens() {}

    /** The Applets home: the installed applets, each opening its detail. */
    public static View main(Screen ctx, Route route) {
        Kit.Page page = new Kit.Page(ctx.context, null);
        page.add(Kit.largeTitle(ctx.context, "Applets"));
        List<Applet> applets = ctx.data.applets();
        if (applets.isEmpty()) {
            page.add(Kit.empty(ctx.context, R.drawable.ns_grid, "No applets yet", "Add one from a repository or a file.",
                "Add applet", () -> ctx.push(Route.Name.AddApplet)));
            return page.root;
        }
        page.add(Kit.section(ctx.context, "Installed · " + applets.size()));
        Kit.Card card = page.card();
        for (Applet applet : applets) {
            Kit.Row row = new Kit.Row(ctx.context).applet(applet.name, applet.accent, applet.icon, 40).title(applet.name)
                .subtitle(applet.incompatible ? Copy.INCOMPATIBLE : applet.version).chevron()
                .click(() -> ctx.push(Route.of(Route.Name.AppletDetail).applet(applet.id)));
            if (applet.update != null && applet.update.version != null) row.pill(applet.update.version, app.nirvana.genesis.settings.Status.Tone.BLUE);
            card.add(row.build());
        }
        page.add(Kit.footer(ctx.context, "The new Applets home comes in a later step."));
        return page.root;
    }
}
