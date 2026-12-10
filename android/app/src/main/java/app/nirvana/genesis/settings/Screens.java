package app.nirvana.genesis.settings;

import android.view.View;
import app.nirvana.genesis.R;
import app.nirvana.genesis.settings.data.Copy;
import app.nirvana.genesis.settings.screens.AddScreens;
import app.nirvana.genesis.settings.screens.AppletPage;
import app.nirvana.genesis.settings.screens.AppletsScreens;
import app.nirvana.genesis.settings.screens.AssistantScreens;
import app.nirvana.genesis.settings.screens.DataScreens;
import app.nirvana.genesis.settings.screens.FactoryScreens;
import app.nirvana.genesis.settings.screens.LogScreens;
import app.nirvana.genesis.settings.screens.SearchScreen;
import app.nirvana.genesis.settings.screens.UpdateScreens;
import app.nirvana.genesis.settings.screens.WelcomeScreens;
import app.nirvana.genesis.settings.screens.YouScreens;

/**
 * The registry from a {@link Route.Name} to the screen that builds it. To add a screen, write
 * {@code static View build(Screen ctx, Route route)} in its area file under
 * {@code settings/screens/} and add a {@code case} here. A route without a case shows a
 * placeholder with a back link, so every route is reachable while screens are being written.
 */
public final class Screens {
    private Screens() {}

    /** A screen: builds the view for a route. */
    public interface Builder {
        View build(Screen ctx, Route route);
    }

    static View build(Screen ctx, Route route) {
        Builder builder = builder(route.name);
        View view = builder == null ? placeholder(ctx, route) : builder.build(ctx, route);
        return view == null ? placeholder(ctx, route) : view;
    }

    private static Builder builder(Route.Name name) {
        switch (name) {
            case Main: return AppletsScreens::main;
            case AllApplets: return AppletsScreens::all;
            case Search: return SearchScreen::search;
            case AppletDetail: return AppletPage::detail;
            case AppletRuntime: return AppletPage::runtime;
            case AppletSites: return AppletPage::sites;
            case AppletStorage: return AppletPage::storage;
            case AppletVersion: return AppletPage::version;
            case Uninstall: return AppletPage::uninstall;
            case AddApplet: return AddScreens::addApplet;
            case InstallReview: return AddScreens::installReview;
            case InstallDone: return AddScreens::installDone;
            case Updates: return UpdateScreens::updates;
            case UpdateReview: return UpdateScreens::updateReview;
            case Data: return DataScreens::home;
            case StorageOverview: return DataScreens::storageOverview;
            case Servelets: return DataScreens::servelets;
            case ServeletDetail: return DataScreens::serveletDetail;
            case Logs: return LogScreens::logs;
            case LogDetail: return LogScreens::logDetail;
            case ExportLogs: return LogScreens::exportLogs;
            case Diagnostics: return LogScreens::diagnostics;
            case Factory: return FactoryScreens::home;
            case FactorySignedOut: return FactoryScreens::signedOut;
            case Repo: return FactoryScreens::repo;
            case PullRequests: return FactoryScreens::pullRequests;
            case PullRequest: return FactoryScreens::pullRequest;
            case Issues: return FactoryScreens::issues;
            case Issue: return FactoryScreens::issue;
            case Assistant: return AssistantScreens::home;
            case AssistantDraft: return AssistantScreens::draft;
            case AssistantFeature: return AssistantScreens::feature;
            case You: return YouScreens::home;
            case Account: return YouScreens::account;
            case SignIn: return YouScreens::signIn;
            case DeviceCode: return YouScreens::deviceCode;
            case Runtime: return YouScreens::runtime;
            case Permissions: return YouScreens::permissions;
            case HomeDrawer: return YouScreens::homeDrawer;
            case DeveloperOptions: return YouScreens::developerOptions;
            case About: return YouScreens::about;
            case Welcome: return WelcomeScreens::welcome;
            default: return null;
        }
    }

    /** A screen not written yet: a back link, its title and an empty state. */
    public static View placeholder(Screen ctx, Route route) {
        Kit.Page page = new Kit.Page(ctx.context, null);
        if (ctx.nav.depth() > 1) page.add(Kit.backTitle(ctx.context, ctx.backLabel(), ctx::back, route.name.title, null));
        else page.add(Kit.largeTitle(ctx.context, route.name.title));
        page.inset(Kit.empty(ctx.context, R.drawable.ns_clock, Copy.COMING_LATER, "This screen is coming in a later step.", null, null), 24);
        return page.root;
    }
}
