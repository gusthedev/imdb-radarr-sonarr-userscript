# IMDb to Radarr/Sonarr Userscript

This repository contains the shared, endpoint-free core for a Tampermonkey userscript that adds Radarr and Sonarr buttons beside canonical IMDb, TMDB, and TVDB title links.

X and Twitter (including subdomains) are excluded to avoid interfering with replies and navigation in Safari. This protection also applies when an older loader evaluates the current shared core; update the core and reload any open X tabs to activate it.

## Privacy model

The loader and shared core are public. Each browser keeps its service addresses, optional API keys and exclusions in Tampermonkey storage.

## Installation

1. [Install the loader](https://raw.githubusercontent.com/gusthedev/imdb-radarr-sonarr-userscript/main/imdb-radarr-sonarr-loader.user.js) in Tampermonkey in Safari or Chrome. Keep only one enabled copy.
2. Open a normal page such as Google. In Tampermonkey’s script menu, choose **Configure Radarr and Sonarr**. Enter both base URLs and any domains to skip. Reload after **Addresses saved**. No API keys are required for add buttons.
3. Use Tampermonkey’s normal **Check for userscript updates** for the loader. It downloads the same GitHub file in both browsers. A new installation stays idle until configured.

Loader 5.8.14 checks both addresses and the skipped domains in Tampermonkey storage before confirming a save. If the save cannot be verified, reopen **Configure Radarr and Sonarr** to see what was stored before trying again. This menu leaves your separate library connections and API keys unchanged.

For a local copy that uses the same name and namespace, confirm that Tampermonkey offers an update. Existing library URLs are used once as defaults if both are present. If your add-screen URLs differ, set them in **Configure Radarr and Sonarr**. Move custom metadata exclusions into **User excludes** and API permissions into **User domain whitelist** before switching. Older example copies with a different identity have separate storage.

Loader 5.8.14 normally stores one shared core and starts it immediately. When an update is pending, the loader temporarily keeps the last working version, even if several downloads arrive before reload. The next page load tries the update and removes the spare on successful startup. If startup fails, the previous core can still start offline. After that first successful start, a later failure requires a fresh download.

Background core checks use conditional requests at most once an hour while the core is running. Tampermonkey menu commands can bypass caches for an update check, show the active, cached and temporary rollback versions, and choose how ambiguous IMDb links behave. This makes the GitHub repository a trusted code source, so review repository changes and protect the GitHub account with strong authentication.

### Checking the loader

Open **IMDb settings** in Tampermonkey or **… → Settings** on a title. The dialog shows the loader running in this tab and its active core. Opening Settings checks the public `loader-version.txt` at most once an hour per installation, shared across tabs. **Check loader now** bypasses the interval. **Check core now** uses the separate shared-core updater. If the saved core differs from the one running in your tab, repeated checks remind you to reload.

- **Available** means GitHub has a newer loader. Use Tampermonkey’s native update command to install it.
- **Installed** means Tampermonkey reported a different loader in this profile. Reload the tab to use it. After a downgrade, tabs still running the higher version show this notice only if both installation dates confirm the lower version was installed later. Missing or tied dates favor the higher version.
- If a check fails, Settings keeps the last known release. The loader check sends an anonymous request for the version only. It sends no page or library data and never runs the response, installs a script, reloads a tab or polls in the background.

## Using the controls

Core 5.8.13 works with existing loaders. Select **Check for shared-core updates now** and reload a result or title page. The script opens a search or an existing title in your app. You still confirm any addition there.

- A film icon opens Radarr and a TV icon opens Sonarr. A green check means the exact ID matched your library. The options button **…** shows the title, provider ID, reason for the choice, library status and current core version. On an IMDb result you can choose the other service there.
- On IMDb, TMDB and TVDB, one control appears near the top of the title page. On Google, any inline title button triggers a shortcut in the upper right. Search terms rank the choices, so adding an actor’s name still works. Use the dropdown to switch titles or **×** to restore all inline buttons for this search. Only the selected button moves to the top. Identical dropdown labels include the provider and ID to help you tell them apart.
- For ambiguous IMDb results, Google title labels and matching Wikipedia or Apple TV links can identify the type. Two different sites can also confirm a movie or series when their results match the same title and have no conflicting year. The script checks up to 40 review headings and short excerpts. It also checks relevant title labels and related searches anywhere on the page, including below those 40 results. It shares the evidence across buttons and makes no extra network requests for classification. When the evidence is inconclusive, both services remain available by default. The **…** menu always offers both for an IMDb search result.
- If Google omits the provider result, an explicit TV or movie search can still show **Search Sonarr** or **Search Radarr** when a Wikipedia or Apple TV link confirms the same title and type. A year before or after the title must match the Wikipedia URL or a dated Apple TV label for the same title. The shortcut follows changes to the Apple TV heading or plain link text. For example, `arrival 2016 movie` shows **Arrival (2016)** and searches Radarr by name. A green check requires an exact library ID.
- If you use the loader based on version 1.6.0 or later, **… → Check for updates** works directly on the page, including when the userscript menu is hard to reach. Reload after the update. **Refresh status** requests fresh data for exact IDs.

## How titles are identified

TMDB and TVDB URLs identify the type directly. On IMDb pages the script reads the current title’s structured data and ignores unrelated recommendations. For an IMDb episode or season with a linked parent series, the button uses that series ID. Without a parent ID, the script skips that episode or season.

For IMDb search results the script prioritizes exact library matches when available, then a confirmed IMDb type, then labels for that result. On Google and DuckDuckGo, matching TMDB or TVDB titles can supply a hint when their types agree. The comparison retains years and non-Latin letters. An ambiguous result defaults to both services. A single release year alone is inconclusive.

Google related searches can also disambiguate a dated result. For example, **The Heat (2013 movie)** can identify **The Heat (2013)** as a film when the visible suggestion and its search query agree. The title and year must both match. This hint stays on the page and never becomes a saved IMDb type.

The new loader remembers up to 500 confirmed IMDb IDs, their type and a timestamp in Tampermonkey storage for up to 90 days. It never learns from search guesses. Returning to a search tab picks up newly confirmed titles. No extra metadata service or API key is required.

## Configuration

- `sonarrBaseUrl` sets the Sonarr address.
- `radarrBaseUrl` sets the Radarr address.
- `ambiguousImdbBehavior` accepts `both`, `radarr`, or `sonarr`. Use the Tampermonkey menu to cycle between them.
- `excludedDomains` skips the listed domains and their subdomains.

No API keys are needed for add-screen buttons. For optional library status, use **Configure library status** in the Tampermonkey menu. Allow only your own API hosts when prompted, or add them to this script’s **User domain whitelist**. With loader 1.7.0 or later, the same setup is available under **…** on a trusted local page served from a loopback address that contains a title link. Use addresses reachable from the browser’s computer. Keep real URLs and keys out of this repository.

Since 5.8.11, the loader writes library settings individually and reads each value back before reporting success. This avoids silent batch failures on iOS. Existing connections need no changes. If an earlier save left a service unconfigured, reopen **Configure library status** after updating and reloading the tab. Enter missing keys only. Leave a key blank to keep it when the prompt offers that option.

Library checks use GET only, coalesce concurrent requests, cache compact results for five minutes, and back off for one minute after failures. Exact IMDb/TMDB/TVDB IDs can show “In Radarr/Sonarr” and open the existing title. Slug-only references and offline/login responses never claim a title is absent. **Refresh library status** invalidates cached results, resets failure backoff, starts fresh requests for displayed services, and ignores older pending responses. API keys stay in private Tampermonkey storage. The core receives only compact library metadata.

In loader 5.8.13, a valid library response still updates the buttons if Tampermonkey cannot save the cache or silently drops a write. The tab can reuse the same compact rows for up to five minutes. A newer shared result takes precedence. Another tab may need its own lookup until storage works again. The next lookup after expiry or a manual refresh tries to save normally.

Changing a connection or refreshing status invalidates both saved and in-memory results for that library. Each affected library gets a new revision before cleanup, so a failed deletion cannot interrupt a verified save or revive old results.

After updating the loader, reload any tabs you had open before the update. Older code can keep using its original connection until reloaded. The new loader uses a separate cache, so those tabs cannot overwrite a fresh result. Changing library settings or refreshing status invalidates pending reads across updated tabs in the same browser profile. Visible tabs can pick up the change immediately. Background tabs check when you return. No polling is required.

Library IDs are indexed once per response. The script skips status requests for title-only searches and checks the other service on demand when you expand an IMDb result. A change to one IMDb heading updates its own result without rebuilding the page’s title index. The script reuses buttons through hover events, delayed labels and library responses. X and Twitter remain excluded.

## Supported links

- Canonical IMDb `/title/<id>` links use `imdb:<id>`. Movies open Radarr and series open Sonarr. Uncertain results follow the configured preference.
- Canonical TMDB `/movie/<id>-<optional-slug>` links open Radarr using `tmdb:<id>`.
- Canonical TMDB `/tv/<id>-<optional-slug>` links open Sonarr using `tmdb:<id>`. An optional locale prefix such as `/pt-BR/` is supported.
- Canonical TVDB `/series/<id-or-slug>` links open Sonarr. Numeric IDs use `tvdb:<id>`. Slug-only links fall back to a title search. When a site adds, changes or removes `data-tvdb-id` or `data-series-id` on a link, the shortcut, inline buttons and Sonarr status follow the current ID. Valid query IDs take priority.
- Canonical TVDB `/movies/<id-or-slug>` links open Radarr with a title search, since Radarr does not look up TVDB movie IDs. The visible title is preferred, with a readable slug as fallback; numeric URLs need a visible title.
- Legacy TVDB series URLs such as `/?tab=series&id=<id>` and `/?tab=series&seriesid=<id>` use the exact numeric TVDB ID.

Links to cast, people, episode lists and other subpages are ignored. The IMDb parent-series rule applies only on the episode or season’s own title page.

## Development checks

Development requires Node.js `>=26.13.1`. Use the version pinned in `.node-version` to match CI.

Keep `loader-version.txt` in sync with the loader’s `@version` and `LOADER_VERSION`. Tests verify the three values, the fixed metadata request, throttling across tabs, offline behavior and the distinction between published and installed releases.

Run `npm ci` followed by `npm test` to exercise canonical URL parsing, legacy TVDB IDs, isolated provider controls and navigation, delayed search-result hydration, page/tab restoration, ambiguous IMDb preferences, safe Google placement, cross-browser DOM wrappers, cold and warm cache behavior, rollback recovery, offline fallback, status reporting, and manual cache bypass. The single CI workflow and weekly dependency updates remain active; there are no separate legacy publishing workflows.

Changes to `imdb-radarr-sonarr.user.js` must change its semantic `@version` relative to the PR base or the previous main revision. Both runtime initialization paths use `CORE_VERSION`, which must match `@version`. CI enforces this consistency even when the core is unchanged, and DOM tests check the normal and excluded-domain instances against the metadata. CI compares the tested PR merge result with its exact base, or the main push tip with the push's previous revision, fetching only that base at depth one; dependency-only (including Dependabot), workflow-only, documentation-only, and loader-only changes do not require a core bump. Only bump a loader version when that loader changes.

To run the same check locally with the base and candidate commits available locally (CI uses the PR merge commit as the candidate):

```sh
node scripts/check-shared-core-version.cjs <base-sha> <candidate-sha> imdb-radarr-sonarr.user.js CORE_VERSION
```
