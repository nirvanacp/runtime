package app.nirvana.genesis;

import static org.junit.Assert.assertEquals;

import app.nirvana.genesis.WebsitePage.History;
import java.util.List;
import org.junit.Test;

/** The entry `GeckoPage` reports for a commit before GeckoView's own history list arrives. */
public class GeckoHistoryTest {
    private static final String HOME = "https://x.com/home";
    private static final String POST = "https://x.com/a/status/1";

    private static History at(int index, String... urls) {
        return new History(index, urls.length, List.of(urls));
    }

    @Test public void aSameDocumentCommitOfTheCurrentUrlKeepsTheEntry() {
        History after = GeckoPage.afterCommit(at(1, HOME, POST), -1, POST, true, false);
        assertEquals(at(1, HOME, POST), after);
    }

    @Test public void aSameDocumentCommitOfAnotherUrlIsANewEntry() {
        History after = GeckoPage.afterCommit(at(0, HOME, POST), -1, POST, true, false);
        assertEquals(at(1, HOME, POST), after);
        after = GeckoPage.afterCommit(at(1, HOME, POST), -1, HOME, true, false);
        assertEquals(at(2, HOME, POST, HOME), after);
    }

    @Test public void aNewDocumentOfTheSameUrlIsANewEntry() {
        History after = GeckoPage.afterCommit(at(0, HOME), -1, HOME, false, false);
        assertEquals(at(1, HOME, HOME), after);
    }

    @Test public void aReloadKeepsTheEntry() {
        History after = GeckoPage.afterCommit(at(0, HOME), -1, HOME, false, true);
        assertEquals(at(0, HOME), after);
    }

    @Test public void aReplacingStepLandsOnTheEntryItAskedFor() {
        History after = GeckoPage.afterCommit(at(1, HOME, POST), 1, HOME, true, false);
        assertEquals(at(1, HOME, HOME), after);
    }

    @Test public void aHistoryMoveLandsOnItsEntry() {
        History after = GeckoPage.afterCommit(at(1, HOME, POST), 0, HOME, true, false);
        assertEquals(at(0, HOME, POST), after);
    }
}
