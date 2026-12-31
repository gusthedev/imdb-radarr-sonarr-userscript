// ==UserScript==
// @name         IMDb to Radarr/Sonarr (Smart + Global)
// @namespace    http://tampermonkey.net/
// @version      5.8.14
// @updateURL    https://raw.githubusercontent.com/gusthedev/imdb-radarr-sonarr-userscript/main/imdb-radarr-sonarr-loader.user.js
// @downloadURL  https://raw.githubusercontent.com/gusthedev/imdb-radarr-sonarr-userscript/main/imdb-radarr-sonarr-loader.user.js
// @description  Loads the shared IMDb/TMDB/TVDB-to-Radarr/Sonarr script with private local configuration.
// @match        *://*/*
// @exclude      *://mdblist.com/*
// @exclude      *://*.mdblist.com/*
// @exclude      *://x.com/*
// @exclude      *://*.x.com/*
// @exclude      *://twitter.com/*
// @exclude      *://*.twitter.com/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @connect      api.github.com
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    const hostname = location.hostname.toLowerCase().replace(/\.$/, '');
    const matchesDomain = domain => hostname === domain || hostname.endsWith('.' + domain);
    if (['x.com', 'twitter.com', 'mdblist.com'].some(matchesDomain)) return;

    // Keep add-screen destinations separate from the optional API credentials.
    const PROFILE_KEY = 'imdbRsLoader.profile.v1';
    const savedProfile = GM_getValue(PROFILE_KEY, null);
    const excludedDomains = savedProfile?.excludedDomains || [];
    if (excludedDomains.some(matchesDomain)) return;

    function serviceUrl(input) {
        try {
            const url = new URL(input);
            if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
                !url.href.includes('?') && !url.href.includes('#')) return url.href.replace(/\/$/, '');
        } catch { /* Invalid or missing address. */ }
        return '';
    }

    // Older installations may already have both destinations in library settings.
    const radarrBaseUrl = serviceUrl(savedProfile?.radarrBaseUrl || GM_getValue('imdbRs.library.movie.url', ''));
    const sonarrBaseUrl = serviceUrl(savedProfile?.sonarrBaseUrl || GM_getValue('imdbRs.library.tv.url', ''));
    // Compare the three settings by value, independent of storage property order.
    function addressSnapshot(profile) {
        return profile && JSON.stringify([profile.radarrBaseUrl, profile.sonarrBaseUrl, profile.excludedDomains]);
    }

    GM_registerMenuCommand('Configure Radarr and Sonarr', () => {
        let original;
        try { original = GM_getValue(PROFILE_KEY, null); }
        catch { return notifyManual('Could not read the saved addresses. Nothing saved. Try again.'); }
        const before = addressSnapshot(original);
        const next = {};
        for (const [name, current] of [['Radarr', original?.radarrBaseUrl || radarrBaseUrl],
            ['Sonarr', original?.sonarrBaseUrl || sonarrBaseUrl]]) {
            const input = window.prompt(name + ' address (base URL, no API key)', current);
            if (input === null) return;
            const url = serviceUrl(input);
            if (!url) return notifyManual('Use an HTTP(S) base URL without credentials, query, or fragment. Nothing saved.');
            next[name.toLowerCase() + 'BaseUrl'] = url;
        }
        const skipped = original?.excludedDomains || excludedDomains;
        const skip = window.prompt('Skip these domains and their subdomains (comma-separated, optional)', skipped.join(', '));
        if (skip === null) return;
        next.excludedDomains = skip.toLowerCase().split(',').map(d => d.trim().replace(/^\.+|\.+$/g, '')).filter(Boolean);
        if (next.excludedDomains.some(d => !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(d))) {
            return notifyManual('Enter domain names without URLs or wildcards. Nothing saved.');
        }
        const expected = addressSnapshot(next);
        let verified = false;
        try {
            if (before !== addressSnapshot(GM_getValue(PROFILE_KEY, null))) {
                return notifyManual('Addresses changed in another tab. Nothing saved. Try again.');
            }
            GM_setValue(PROFILE_KEY, next);
            verified = expected === addressSnapshot(GM_getValue(PROFILE_KEY, null));
        } catch { /* The write may have committed. Never roll back over a concurrent edit. */ }
        if (!verified) {
            return notifyManual('Could not verify the address save. Reopen Configure Radarr and Sonarr to check both addresses and skipped domains.');
        }
        notifyManual('Addresses saved. Reload the page. Optional library connections are managed separately.');
    });
    if (!radarrBaseUrl || !sonarrBaseUrl) return;
    if (!savedProfile) GM_setValue(PROFILE_KEY, { radarrBaseUrl, sonarrBaseUrl, excludedDomains });

    // These are supplied only by the trusted core on an IMDb title page.
    const libraryTypes = ['movie', 'tv'];
    const TYPE_KEY = 'imdbRs.titleTypes.v1';
    const TYPE_TTL = 90 * 24 * 60 * 60_000;
    let titleTypes;
    function getTitleType(id) {
        titleTypes ??= GM_getValue(TYPE_KEY, {});
        const entry = titleTypes?.[id];
        const age = Date.now() - entry?.at;
        if (age >= 0 && age < TYPE_TTL) return entry.type;
    }

    function rememberTitleType(id, type) {
        if (!matchesDomain('imdb.com') || !/^tt\d+$/.test(id) || !libraryTypes.includes(type)) return;
        const now = Date.now();
        const entries = Object.entries(GM_getValue(TYPE_KEY, {}) || {})
            .filter(([key, row]) => key !== id && row?.at <= now && now - row.at < TYPE_TTL);
        titleTypes = Object.fromEntries(entries.slice(-499));
        titleTypes[id] = { type, at: now };
        GM_setValue(TYPE_KEY, titleTypes);
    }

    const AMBIGUOUS_BEHAVIOR_KEY = 'imdbRsLoader.ambiguousBehavior.v1';
    const ambiguousChoices = ['both', 'radarr', 'sonarr'];
    function ambiguousBehavior() {
        const value = GM_getValue(AMBIGUOUS_BEHAVIOR_KEY, 'both');
        return ambiguousChoices.includes(value) ? value : 'both';
    }

    const libraryStates = new Map();
    let watchingLibrary = false;
    // Tabs still running 5.8.3 can write unversioned cache entries until reloaded.
    const libraryCacheKey = type => `imdbRs.library.${type}.cache.v2`;
    const LIBRARY_TTL = 5 * 60 * 1000;

    function libraryConnection(type) {
        const prefix = `imdbRs.library.${type}`;
        return {
            baseUrl: GM_getValue(prefix + '.url', ''),
            apiKey: GM_getValue(prefix + '.key', ''),
            revision: GM_getValue(prefix + '.revision', '')
        };
    }

    function isCurrent(type, state, current = libraryConnection(type)) {
        return state.revision === current.revision && state.baseUrl === current.baseUrl && state.apiKey === current.apiKey;
    }

    function readLibrary(type) {
        if (!libraryTypes.includes(type)) return Promise.resolve({ state: 'unconfigured' });
        if (!watchingLibrary) watchLibrary();
        const stored = libraryConnection(type);
        let connection = libraryStates.get(type);
        if (!connection || !isCurrent(type, connection, stored)) {
            connection = stored;
            libraryStates.set(type, connection);
        }
        if (!connection.baseUrl || !connection.apiKey) return Promise.resolve({ state: 'unconfigured' });
        if (connection.request) return connection.request;
        const cacheKey = libraryCacheKey(type);
        const fresh = (entry, now) => entry?.revision === connection.revision && entry.baseUrl === connection.baseUrl
            && Array.isArray(entry.rows) && entry.at <= now && now - entry.at < LIBRARY_TTL;
        function freshCache(now) {
            let shared;
            try { shared = GM_getValue(cacheKey, null); } catch { /* Cache storage is optional. */ }
            const local = connection.snapshot;
            const sharedFresh = fresh(shared, now);
            if (fresh(local, now) && (!sharedFresh || local.startedAt > (shared.startedAt ?? shared.at))) return local;
            delete connection.snapshot;
            if (sharedFresh) return shared;
        }
        const ready = ({ rows, at }) => ({ state: 'ready', rows, at });
        const startedAt = Date.now();
        const cached = freshCache(startedAt);
        if (cached) return Promise.resolve(ready(cached));
        const failureAge = startedAt - connection.failedAt;
        if (failureAge >= 0 && failureAge < 60_000) return Promise.resolve({ state: 'unavailable' });
        // Check shared storage even if this tab has not regained focus yet.
        const current = () => libraryStates.get(type) === connection && isCurrent(type, connection);
        const request = new Promise(resolve => {
            let handle, settled = false;
            const finish = result => {
                settled = true;
                window.clearTimeout(timer);
                resolve(result);
            };
            const fail = () => {
                if (settled) return;
                connection.failedAt = Date.now();
                finish({ state: 'unavailable' });
            };
            // Anonymous requests can ignore the manager's timeout.
            const timeout = 30_000;
            const timer = window.setTimeout(() => {
                fail();
                try { handle?.abort?.(); } catch { /* Already closed. */ }
            }, timeout);
            try {
                const base = serviceUrl(connection.baseUrl);
                if (!base) return fail();
                const url = base + '/api/v3/' + (type === 'tv' ? 'series' : 'movie');
                handle = GM_xmlhttpRequest({
                    method: 'GET', url, timeout, redirect: 'error', anonymous: true,
                    headers: { 'X-Api-Key': connection.apiKey, Accept: 'application/json' },
                    onload(response) {
                        if (settled) return;
                        try {
                            if (response.status !== 200) return fail();
                            if (!current()) return finish({ state: 'unavailable' });
                            const data = JSON.parse(response.responseText);
                            if (!Array.isArray(data)) return fail();
                            // Validate and project in one pass. Never cache paths, artwork, or credentials.
                            const rows = [];
                            const validField = value => value == null || typeof value === 'string' || Number.isSafeInteger(value);
                            for (const item of data) {
                                if (!Number.isSafeInteger(item?.id) || item.id <= 0 || !validField(item.imdbId)
                                    || !validField(item.tmdbId) || !validField(item.tvdbId) || !validField(item.titleSlug)) return fail();
                                rows.push({
                                    id: item.id, imdbId: item.imdbId || '', tmdbId: item.tmdbId || 0,
                                    tvdbId: item.tvdbId || 0, titleSlug: item.titleSlug || '',
                                    monitored: item.monitored === true,
                                    hasFile: type === 'movie' ? item.hasFile === true : (item.statistics?.episodeFileCount || 0) > 0
                                });
                            }
                            if (!current()) return finish({ state: 'unavailable' });
                            // A later request in another tab may have finished first.
                            const at = Date.now();
                            const latest = freshCache(at);
                            if (latest && (latest.startedAt ?? latest.at) >= startedAt) return finish(ready(latest));
                            const { baseUrl, revision } = connection;
                            const snapshot = { baseUrl, revision, startedAt, at, rows };
                            try { GM_setValue(cacheKey, snapshot); } catch { /* Keep the validated result in this tab. */ }
                            if (!current()) return finish({ state: 'unavailable' });
                            // Writes can silently disappear. Reuse the same rows without a second full storage read.
                            connection.snapshot = snapshot;
                            delete connection.failedAt;
                            finish(ready(snapshot));
                        } catch { fail(); }
                    },
                    onerror: fail, ontimeout: fail, onabort: fail
                });
            } catch { fail(); }
        });
        connection.request = request;
        request.then(() => { delete connection.request; });
        return request;
    }

    globalThis.IMDB_RS_CONFIG = Object.freeze({
        sonarrBaseUrl, radarrBaseUrl, excludedDomains,
        ambiguousImdbBehavior: ambiguousBehavior(),
        getTitleType, rememberTitleType, refreshLibrary, readLibrary,
        // Keep credential entry out of third-party sites. The menu remains available everywhere.
        configureLibrary: ['127.0.0.1', 'localhost', '[::1]'].includes(hostname) ? configureLibrary : undefined,
        resetTitleCache() { titleTypes = undefined; },
        checkForUpdate: () => checkForSharedCoreUpdate(true),
        openSettings
    });

    // The raw.githubusercontent.com edge can serve an older branch revision for
    // several minutes. GitHub's contents API with the raw media type resolves
    // the current branch ref directly.
    const SHARED_SCRIPT_URL = 'https://api.github.com/repos/gusthedev/imdb-radarr-sonarr-userscript/contents/imdb-radarr-sonarr.user.js?ref=main';
    const LOADER_VERSION_URL = 'https://api.github.com/repos/gusthedev/imdb-radarr-sonarr-userscript/contents/loader-version.txt?ref=main';
    const UPDATE_INTERVAL = 60 * 60 * 1000;
    const REQUEST_TIMEOUT = 15_000;
    const INSTANCE_KEY = Symbol.for('shared.imdb.radarr.sonarr.instance');
    const STORAGE = Object.freeze({
        installed: 'imdbRsLoader.installed.v1',
        published: 'imdbRsLoader.published.v1',
        source: 'imdbRsLoader.sharedCore.source.v2',
        fallbackSource: 'imdbRsLoader.sharedCore.fallbackSource.v2',
        etag: 'imdbRsLoader.sharedCore.etag.v2',
        lastAttempt: 'imdbRsLoader.sharedCore.lastAttempt.v2',
        rejectedSignature: 'imdbRsLoader.sharedCore.rejectedSignature.v2'
    });

    // Remove keys retired by earlier loaders once, without touching the live v2
    // fallback until we know whether the downloaded core can start.
    const migrated = 'imdbRsLoader.sharedCore.cleaned.v2';
    if (!GM_getValue(migrated, false)) {
        for (const field of ['source', 'fallbackSource', 'etag', 'rejectedSignature', 'lastAttempt']) {
            GM_deleteValue('imdbRsLoader.sharedCore.' + field + '.v1');
        }
        GM_deleteValue('imdbRsLoader.sharedCore.startedSignature.v2');
        GM_setValue(migrated, true);
    }

    let activeCore, updateInFlight;

    function validatedCore(source) {
        if (typeof source !== 'string' || source.length < 1_000 || source.length > 500_000) return null;
        if (source === activeCore?.source) return activeCore;
        const header = source.match(/^\/\/ ==UserScript==\r?\n([\s\S]*?)^\/\/ ==\/UserScript==[ \t]*\r?$/m);
        if (!header || header.index !== 0) return null;
        const fields = {};
        for (const [, name, value] of header[1].matchAll(/^\/\/[ \t]+@(name|namespace|version)[ \t]+([^\r\n]*)/gm)) {
            if (Object.hasOwn(fields, name)) return null;
            fields[name] = value.trim();
        }
        if (fields.name !== 'IMDb to Radarr/Sonarr (Shared Core)' || fields.namespace !== 'shared.imdb.radarr.sonarr') return null;
        if (!/^\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(fields.version)) return null;
        if (!source.includes('globalThis.IMDB_RS_CONFIG')) return null;

        try {
            new Function(source);
            return { source, version: fields.version };
        } catch {
            return null;
        }
    }

    function sourceSignature(source) {
        let hash = 0x811c9dc5;
        for (let index = 0; index < source.length; index += 1) {
            hash ^= source.charCodeAt(index);
            hash = Math.imul(hash, 0x01000193);
        }
        return `${source.length}:${(hash >>> 0).toString(16).padStart(8, '0')}`;
    }

    function readCachedCore(key, label) {
        const source = GM_getValue(key, '');
        const core = validatedCore(source);
        if (source && !core && GM_getValue(key, '') === source) {
            GM_deleteValue(key);
            console.warn(`[IMDb to Radarr/Sonarr loader] Discarded an invalid cached ${label}.`);
        }
        return core;
    }

    function executeSharedCore(core) {
        if (globalThis[INSTANCE_KEY] || activeCore) return core.source === activeCore?.source;
        const { source } = core;
        try {
            eval(`${source}\n//# sourceURL=imdb-radarr-sonarr.user.js`);
            if (!globalThis[INSTANCE_KEY]) throw new Error('The shared core returned without initializing.');
        } catch (error) {
            // A failed core may have registered before throwing. Let rollback run.
            Reflect.deleteProperty(globalThis, INSTANCE_KEY);
            GM_setValue(STORAGE.rejectedSignature, sourceSignature(source));
            console.error('[IMDb to Radarr/Sonarr loader] Could not start the shared script.', error);
            return false;
        }
        activeCore = core;
        refreshSettings();
        const rejected = GM_getValue(STORAGE.rejectedSignature, '');
        if (rejected && rejected === sourceSignature(source)) GM_deleteValue(STORAGE.rejectedSignature);
        return true;
    }

    function startCachedCore() {
        if (activeCore || globalThis[INSTANCE_KEY]) return;
        const primary = readCachedCore(STORAGE.source, 'shared core');
        if (primary && executeSharedCore(primary)) {
            // A different tab may already have staged the next update.
            if (GM_getValue(STORAGE.fallbackSource, '') && GM_getValue(STORAGE.source, '') === primary.source) {
                GM_deleteValue(STORAGE.fallbackSource);
            }
            return;
        }
        if (GM_getValue(STORAGE.source, '') !== (primary?.source || '')) return;
        if (primary) GM_deleteValue(STORAGE.source);
        GM_deleteValue(STORAGE.etag);
        const fallback = readCachedCore(STORAGE.fallbackSource, 'fallback core');
        if (fallback && fallback.source !== primary?.source && executeSharedCore(fallback)) {
            if (GM_getValue(STORAGE.source, '') || GM_getValue(STORAGE.fallbackSource, '') !== fallback.source) return;
            GM_setValue(STORAGE.source, fallback.source);
            GM_deleteValue(STORAGE.fallbackSource);
            console.warn(`[IMDb to Radarr/Sonarr loader] Restored shared core ${fallback.version}.`);
        } else if (fallback && GM_getValue(STORAGE.fallbackSource, '') === fallback.source) {
            GM_deleteValue(STORAGE.fallbackSource);
        }
    }

    function notifyManual(message) {
        window.alert(`[IMDb to Radarr/Sonarr loader] ${message}`);
    }

    function saveUpdate(primary, nextSource) {
        // No fallback means the cached core already started. Consult storage
        // at commit time, since another tab can confirm it during the request.
        const pending = GM_getValue(STORAGE.fallbackSource, '');
        const working = primary || activeCore?.source;
        if (!pending && working && working !== nextSource) GM_setValue(STORAGE.fallbackSource, working);
        GM_setValue(STORAGE.source, nextSource);
        if (pending === nextSource) GM_deleteValue(STORAGE.fallbackSource);
    }

    function lastCoreAttempt() {
        const last = Number(GM_getValue(STORAGE.lastAttempt, 0));
        // Concurrent attempts can advance the timestamp by a few milliseconds.
        // Treat a timestamp more than one request timeout ahead as a clock correction.
        return last <= Date.now() + REQUEST_TIMEOUT ? last : 0;
    }

    function notifyCoreStatus(core) {
        notifyManual(core.source === activeCore?.source
            ? `The shared core is current (${core.version}).`
            : `Shared core ${core.version} was saved. Reload the page to use it.`);
    }

    function checkForSharedCoreUpdate(manual = false) {
        if (updateInFlight) {
            if (manual) notifyManual('An update check is already running.');
            return;
        }

        const attempt = Math.max(Date.now(), lastCoreAttempt() + 1);
        GM_setValue(STORAGE.lastAttempt, attempt);

        if (!activeCore && GM_getValue(STORAGE.source, '')) startCachedCore();
        const cached = readCachedCore(STORAGE.source, 'shared core');
        const primary = cached?.source || '';
        const etag = !manual && primary ? GM_getValue(STORAGE.etag, '') : '';
        const headers = {
            Accept: 'application/vnd.github.raw+json',
            'X-GitHub-Api-Version': '2022-11-28',
            ...(etag ? { 'If-None-Match': etag } : {})
        };
        if (manual) {
            headers['Cache-Control'] = 'no-cache';
            headers.Pragma = 'no-cache';
        }

        function finish() {
            if (updateInFlight !== request) return false;
            updateInFlight = null;
            return true;
        }

        function fail(message, error) {
            if (!activeCore && GM_getValue(STORAGE.source, '')) startCachedCore();
            const suffix = activeCore ? ' The cached core remains active.' : '';
            console.warn(`[IMDb to Radarr/Sonarr loader] ${message}${suffix}`, error || '');
            if (manual) notifyManual(`${message}${suffix}`);
        }

        const request = {
            method: 'GET',
            url: manual ? `${SHARED_SCRIPT_URL}&tm_refresh=${Date.now()}` : SHARED_SCRIPT_URL,
            headers,
            timeout: REQUEST_TIMEOUT,
            onload(response) {
                if (!finish()) return;

                // Ignore replies superseded by another tab or a rollback. With
                // two cold starts, let the first successful response fill the empty cache.
                if (GM_getValue(STORAGE.source, '') !== primary ||
                    (primary && GM_getValue(STORAGE.lastAttempt, 0) !== attempt)) {
                    startCachedCore();
                    if (manual) notifyManual('Another tab changed the shared core or started a newer check. Check shared-core status.');
                    return;
                }

                if (response.status === 304 && primary) {
                    if (!activeCore) executeSharedCore(cached);
                    if (manual) notifyCoreStatus(cached);
                    return;
                }
                if (response.status !== 200) return fail(`GitHub returned HTTP ${response.status}.`);

                const changed = response.responseText !== primary;
                const next = changed ? validatedCore(response.responseText) : cached;
                if (!next) return fail('GitHub returned an invalid shared core; it was not saved.');

                const { source: nextSource, version } = next;
                const rejected = GM_getValue(STORAGE.rejectedSignature, '');
                if (rejected && sourceSignature(nextSource) === rejected) {
                    return fail(`Shared core ${version} failed to start previously and was not saved again.`);
                }

                const executedNow = !activeCore && !primary;
                if (executedNow && !executeSharedCore(next)) {
                    return fail(`Shared core ${version} could not start and was not saved.`);
                }
                if (changed) saveUpdate(primary, nextSource);
                const nextEtag = String(response.responseHeaders || '').match(/^[ \t]*etag[ \t]*:([^\r\n]*)/im)?.[1].trim();
                if (nextEtag) GM_setValue(STORAGE.etag, nextEtag);
                else GM_deleteValue(STORAGE.etag);

                if (manual) {
                    if (executedNow) notifyManual(`Shared core ${version} was saved and started.`);
                    else notifyCoreStatus(next);
                } else if (changed && primary) {
                    console.info(`[IMDb to Radarr/Sonarr loader] Shared core ${version} cached for the next page load.`);
                }
            },
            onerror(error) {
                if (finish()) fail('The shared core update check failed.', error);
            },
            onabort() {
                if (finish()) fail('The shared core update check was cancelled.');
            },
            ontimeout() {
                if (finish()) fail('The shared core update check timed out.');
            }
        };
        updateInFlight = request;
        try {
            GM_xmlhttpRequest(request);
        } catch (error) {
            if (finish()) fail('The shared core update check could not start.', error);
            else throw error;
        }
    }

    // Only local Tampermonkey metadata can establish which loader was installed.
    const LOADER_VERSION = '5.8.14';
    const stable = value => typeof value === 'string' && value.length <= 47
        && /^(?:0|[1-9]\d{0,14})(?:\.(?:0|[1-9]\d{0,14})){2}$/.test(value);
    function release(info) {
        if (!stable(info?.version)) return null;
        const stamp = info.lastModified;
        return { version: info.version, lastModified: Number.isSafeInteger(stamp) && stamp > 0 ? stamp : 0 };
    }
    const scriptInfo = () => typeof GM_info !== 'undefined' && GM_info?.script;
    const running = release(scriptInfo()) || release({ version: LOADER_VERSION });

    function compare(a, b) {
        const x = a.split('.').map(Number), y = b.split('.').map(Number);
        return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    }

    function newerInstallation(candidate, saved) {
        if (!saved) return true;
        // Only two distinct timestamps can establish that a downgrade happened later.
        if (candidate.lastModified && saved.lastModified && candidate.lastModified !== saved.lastModified) {
            return candidate.lastModified > saved.lastModified;
        }
        return candidate.version === saved.version
            ? candidate.lastModified > saved.lastModified
            : compare(candidate.version, saved.version) > 0;
    }

    function installedLoader() {
        const latest = release(GM_getValue(STORAGE.installed)) || running;
        const live = release(scriptInfo());
        // Some managers update GM_info in place. Others only expose new installs in fresh tabs.
        if (live?.version === running.version) {
            // A restored version must be dated later than both the startup and the saved install.
            return latest.lastModified && live.lastModified > Math.max(running.lastModified, latest.lastModified)
                ? live : latest;
        }
        return live && newerInstallation(live, latest) ? live : latest;
    }
    try {
        // Record on startup only. Resuming an old tab must never undo a later installation.
        const saved = release(GM_getValue(STORAGE.installed));
        if (newerInstallation(running, saved)) GM_setValue(STORAGE.installed, running);
    } catch { /* Optional version sharing must not block cached startup. */ }

    function pageAllowed() {
        const profile = GM_getValue(PROFILE_KEY, null);
        return profile && !profile.excludedDomains?.some(matchesDomain);
    }

    // This request accepts no caller input. Its response is never treated as script source.
    function fetchLoaderVersion() {
        return new Promise(resolve => {
            let request;
            function finish(version) {
                window.clearTimeout(timer);
                resolve(version);
            }
            const fail = () => finish(null);
            // Anonymous requests can ignore the native timeout.
            const timer = window.setTimeout(() => {
                fail();
                try { request?.abort?.(); } catch { /* Already closed. */ }
            }, REQUEST_TIMEOUT);
            try {
                request = GM_xmlhttpRequest({
                    method: 'GET', url: LOADER_VERSION_URL, anonymous: true, redirect: 'error', nocache: true,
                    headers: { Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28' },
                    timeout: REQUEST_TIMEOUT,
                    onload({ status, responseText, finalUrl }) {
                        if (status !== 200 || (finalUrl && finalUrl !== LOADER_VERSION_URL)
                            || typeof responseText !== 'string' || responseText.length > 64) return fail();
                        const version = responseText.replace(/\r?\n$/, '');
                        finish(stable(version) ? version : null);
                    },
                    onerror: fail, ontimeout: fail, onabort: fail
                });
            } catch { fail(); }
        });
    }

    let settings, watchingSettings = false;
    const LEASE = REQUEST_TIMEOUT + 5_000;
    function pending(check) {
        const remaining = check?.until - Date.now();
        return check?.owner && remaining > 0 && remaining <= LEASE;
    }

    function refreshSettings() {
        if (!settings?.dialog.open) return;
        const { status, notice, button, versions, checked } = settings;
        versions.textContent = `Loader ${running.version} · Active core ${globalThis[INSTANCE_KEY]?.version || activeCore?.version || 'none'}`;
        window.clearTimeout(settings.expiry);
        button.disabled = false;
        try {
            const installed = installedLoader();
            notice.textContent = installed.version !== running.version && newerInstallation(installed, running)
                ? `Loader ${installed.version} installed. Reload this tab to use it.` : '';
            const check = GM_getValue(STORAGE.published);
            const version = release(check)?.version;
            checked.textContent = check?.lastAttempt ? 'Last loader check ' + new Date(check.lastAttempt).toLocaleTimeString() : '';
            if (pending(check)) {
                status.textContent = 'Checking for a newer loader…';
                button.disabled = true;
                // Recover if a tab closed mid-check. This never starts a request.
                settings.expiry = window.setTimeout(refreshSettings, check.until - Date.now() + 5);
            } else if (check?.failed || check?.owner) {
                status.textContent = 'Loader check failed.' + (version ? ` Last known release ${version}.` : '');
            } else if (version && compare(version, installed.version) > 0 && compare(version, running.version) > 0) {
                status.textContent = `Loader ${version} available. Use Tampermonkey to update.`;
            } else {
                status.textContent = version ? `Published loader ${version}` : 'No loader check yet.';
            }
        } catch { status.textContent = 'Loader check unavailable.'; }
    }

    async function checkLoader(manual = false) {
        try {
            if (!settings?.dialog.open || !pageAllowed()) return;
            const last = GM_getValue(STORAGE.published, null);
            const age = Date.now() - last?.lastAttempt;
            if (pending(last) || (!manual && age >= 0 && age < UPDATE_INTERVAL)) return;
            const claim = { owner: Math.random().toString(36), until: Date.now() + LEASE,
                lastAttempt: last?.lastAttempt || 0, version: release(last)?.version || '' };
            const owns = () => pending(claim) && GM_getValue(STORAGE.published)?.owner === claim.owner;
            GM_setValue(STORAGE.published, claim);
            refreshSettings();
            // Let concurrent tabs observe the same reservation before starting the request.
            await new Promise(resolve => window.setTimeout(resolve, 100));
            if (!owns()) return refreshSettings();
            if (!pageAllowed()) {
                GM_setValue(STORAGE.published, last);
                return refreshSettings();
            }
            const lastAttempt = Date.now();
            GM_setValue(STORAGE.published, { ...claim, lastAttempt });
            const version = await fetchLoaderVersion();
            if (owns()) {
                // Once sent, even a discarded response counts toward the hourly limit.
                const accepted = pageAllowed() && version;
                GM_setValue(STORAGE.published, { version: accepted || claim.version, lastAttempt, failed: !accepted });
            }
            refreshSettings();
        } catch {
            if (settings) {
                settings.status.textContent = 'Loader check unavailable.';
                settings.button.disabled = false;
            }
        }
    }

    function openSettings() {
        if (!settings?.dialog.open) {
            const host = document.createElement('div');
            host.id = 'imdb-rs-settings';
            const shadow = host.attachShadow({ mode: 'open' });
            function append(parent, tag, text) {
                const node = document.createElement(tag);
                if (text) node.textContent = text;
                parent.appendChild(node);
                return node;
            }
            append(shadow, 'style', `
                :host { color-scheme:light dark; }
                dialog { width:min(360px, calc(100vw - 60px)); padding:18px; margin:auto; color:CanvasText;
                    background:Canvas; border:1px solid #8886; border-radius:18px; font:14px/1.45 system-ui,sans-serif;
                    box-shadow:0 12px 50px #0003; }
                dialog::backdrop { background:#0c121e60; }
                header, footer { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
                h2 { font-size:17px; margin:0; }
                p { margin:8px 0; }
                p:empty { display:none; }
                p:first-of-type { padding-bottom:14px; border-bottom:1px solid #8885; }
                footer { margin-top:16px; }
                button { background:transparent; color:inherit; font:inherit; border:1px solid #8887;
                    min-height:38px; border-radius:12px; padding:6px 10px; cursor:pointer; }
                button:disabled { opacity:.6; cursor:wait; }
                @media (pointer:coarse) { button { min-height:44px; } }
            `);
            const dialog = append(shadow, 'dialog');
            dialog.setAttribute('aria-labelledby', 'heading');
            const header = append(dialog, 'header');
            append(header, 'h2', 'IMDb settings').id = 'heading';
            append(header, 'button', 'Done').onclick = () => dialog.close();
            const versions = append(dialog, 'p');
            const notice = append(dialog, 'p');
            const status = append(dialog, 'p');
            const checked = append(dialog, 'small');
            for (const node of [notice, status]) node.setAttribute('role', 'status');
            const footer = append(dialog, 'footer');
            const button = append(footer, 'button', 'Check loader now');
            button.onclick = event => { if (event.isTrusted) checkLoader(true); };
            append(footer, 'button', 'Check core now').onclick = event => {
                if (event.isTrusted) checkForSharedCoreUpdate(true);
            };
            document.documentElement.appendChild(host);
            settings = { dialog, versions, notice, status, button, checked };
            dialog.addEventListener('close', () => {
                if (settings?.dialog === dialog) {
                    window.clearTimeout(settings.expiry);
                    settings = null;
                }
                host.remove();
            }, { once: true });
            dialog.showModal();
        }
        if (!watchingSettings) {
            watchingSettings = true;
            window.addEventListener('focus', refreshSettings);
            window.addEventListener('pageshow', refreshSettings);
            document.addEventListener('visibilitychange', refreshSettings);
            if (typeof GM_addValueChangeListener === 'function') {
                for (const key of [STORAGE.installed, STORAGE.published]) {
                    try { GM_addValueChangeListener(key, refreshSettings); } catch { /* Recheck on focus. */ }
                }
            }
        }
        refreshSettings();
        checkLoader();
    }

    GM_registerMenuCommand('IMDb settings', openSettings);
    GM_registerMenuCommand('Check for shared-core updates now', globalThis.IMDB_RS_CONFIG.checkForUpdate);

    GM_registerMenuCommand('Show shared-core status', () => {
        const primary = readCachedCore(STORAGE.source, 'shared core');
        const fallback = readCachedCore(STORAGE.fallbackSource, 'fallback core');
        const lastAttempt = Number(GM_getValue(STORAGE.lastAttempt, 0)) || 0;
        notifyManual([
            `Active: ${globalThis[INSTANCE_KEY]?.version || activeCore?.version || 'none'}`,
            `Cached: ${primary?.version || 'none'}`,
            `Rollback: ${fallback?.version || 'none'}`,
            `Ambiguous IMDb: ${ambiguousBehavior()}`,
            `Last update check: ${lastAttempt ? new Date(lastAttempt).toLocaleString() : 'never'}`
        ].join('\n'));
    });

    GM_registerMenuCommand('Cycle ambiguous IMDb action', () => {
        const next = ambiguousChoices[(ambiguousChoices.indexOf(ambiguousBehavior()) + 1) % ambiguousChoices.length];
        GM_setValue(AMBIGUOUS_BEHAVIOR_KEY, next);
        notifyManual(`Ambiguous IMDb results will use ${next}. Reload the page to apply it.`);
    });

    // Only tabs that have displayed library status need to reconcile on return.
    function syncLibraryStatus() {
        let changed = false;
        for (const [type, state] of libraryStates) {
            if (isCurrent(type, state)) continue;
            libraryStates.delete(type);
            changed = true;
        }
        if (changed) globalThis[INSTANCE_KEY]?.refreshLibraryStatus?.();
    }

    // Install listeners only on pages that actually check a library.
    function watchLibrary() {
        watchingLibrary = true;
        window.addEventListener?.('focus', syncLibraryStatus);
        window.addEventListener?.('pageshow', syncLibraryStatus);
        window.document?.addEventListener('visibilitychange', () => {
            if (!window.document.hidden) syncLibraryStatus();
        });
        if (typeof GM_addValueChangeListener !== 'function') return;
        for (const type of libraryTypes) {
            GM_addValueChangeListener(`imdbRs.library.${type}.revision`, (_key, _old, _next, remote) => {
                if (remote && !window.document?.hidden) syncLibraryStatus();
            });
        }
    }

    // Some iOS managers expose GM_setValues but silently drop the entire batch.
    // Verify each write, including the key clear before switching API hosts.
    function invalidateLibrary(types, settings = {}) {
        const undo = [];
        function write(key, value, guard) {
            if (guard && !guard()) throw new Error('Connection changed');
            const before = GM_getValue(key, null);
            if (before === value) return;
            undo.push({ key, before, value, guard });
            GM_setValue(key, value);
            if (GM_getValue(key, null) !== value) throw new Error('Storage mismatch');
        }
        try {
            for (const type of types) {
                const prefix = `imdbRs.library.${type}`;
                if (!Object.hasOwn(settings, prefix + '.url')) continue;
                const url = settings[prefix + '.url'];
                const host = () => GM_getValue(prefix + '.url', '');
                const previous = host();
                if (url !== previous) {
                    const hasNoKey = () => !GM_getValue(prefix + '.key', '');
                    if (!hasNoKey()) write(prefix + '.key', '', () => host() === previous);
                    if (host() !== previous) throw new Error('Connection changed');
                    write(prefix + '.url', url, hasNoKey);
                }
                write(prefix + '.key', settings[prefix + '.key'], () => host() === url);
            }
            // Publish revisions last so listeners see the complete connections.
            for (const type of types) write(`imdbRs.library.${type}.revision`, Date.now() + '-' + Math.random());
        } catch {
            // Reverse the same safe order. Stop if another tab intervened or storage is still failing.
            try {
                for (const { key, before, value, guard } of undo.reverse()) {
                    const current = GM_getValue(key, null);
                    if (current === before) continue;
                    if (current !== value || (guard && !guard())) break;
                    if (before === null) GM_deleteValue(key);
                    else GM_setValue(key, before);
                    if (GM_getValue(key, null) !== before) break;
                }
            } catch { /* Never include storage errors or credentials in the alert. */ }
            notifyManual('Could not verify the library save. Check your settings in Tampermonkey and try again.');
            syncLibraryStatus();
            return false;
        }
        // Verified revisions already invalidate old results. Reclaim each entry independently.
        for (const type of types) {
            for (const key of [libraryCacheKey(type), `imdbRs.library.${type}.cache.v1`]) {
                try { GM_deleteValue(key); } catch { /* A retained entry cannot block the refresh. */ }
            }
        }
        syncLibraryStatus();
        return true;
    }

    function configureLibrary() {
        const original = new Map(libraryTypes.map(type => [type, libraryConnection(type)]));
        const changed = [];
        const settings = {};
        for (const [type, name] of [['movie', 'Radarr'], ['tv', 'Sonarr']]) {
            const current = original.get(type);
            const defaultUrl = current.baseUrl || globalThis.IMDB_RS_CONFIG[type === 'movie' ? 'radarrBaseUrl' : 'sonarrBaseUrl'];
            const input = window.prompt(`${name} API base URL (blank disables status):`, defaultUrl);
            if (input === null) return;
            const url = input.trim().replace(/\/$/, '');
            if (url && !serviceUrl(url)) {
                return notifyManual('Use an HTTP(S) base URL without credentials, query, or fragment.');
            }
            const keep = url === current.baseUrl && current.apiKey;
            const key = url ? window.prompt(`${name} API key${keep ? ' (blank keeps current key)' : ''}:`, '') : '';
            if (key === null) return;
            const apiKey = key.trim() || keep || '';
            if (url && !apiKey) return notifyManual(`Enter a key for the new ${name} address. Nothing saved.`);
            if (url === current.baseUrl && apiKey === current.apiKey) continue;
            changed.push(type);
            settings[`imdbRs.library.${type}.url`] = url;
            settings[`imdbRs.library.${type}.key`] = apiKey;
        }
        // A prompt can stay open while another tab replaces the credentials.
        for (const [type, state] of original) {
            if (!isCurrent(type, state)) return notifyManual('Library settings changed in another tab. Nothing saved. Try again.');
        }
        if (changed.length && !invalidateLibrary(changed, settings)) return;
        notifyManual('Library-status settings saved.');
    }
    GM_registerMenuCommand('Configure library status', configureLibrary);

    function refreshLibrary() {
        invalidateLibrary(libraryTypes);
    }
    GM_registerMenuCommand('Refresh library status', refreshLibrary);

    startCachedCore();

    const lastAttempt = lastCoreAttempt();
    // A recent failed request must never strand a page without a core. When
    // nothing initialized, recover immediately; only throttle background
    // update checks while a working core is already active.
    if (!globalThis[INSTANCE_KEY] || Date.now() - lastAttempt >= UPDATE_INTERVAL) {
        checkForSharedCoreUpdate();
    }
})();
