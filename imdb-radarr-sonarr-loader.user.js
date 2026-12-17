// ==UserScript==
// @name         IMDb to Radarr/Sonarr (Smart + Global)
// @namespace    http://tampermonkey.net/
// @version      5.8.4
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
// @grant        GM_setValues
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
    GM_registerMenuCommand('Configure Radarr and Sonarr', () => {
        const next = {};
        for (const [name, current] of [['Radarr', radarrBaseUrl], ['Sonarr', sonarrBaseUrl]]) {
            const input = window.prompt(name + ' address (base URL, no API key)', current);
            if (input === null) return;
            const url = serviceUrl(input);
            if (!url) return notifyManual('Use an HTTP(S) base URL without credentials, query, or fragment. Nothing saved.');
            next[name.toLowerCase() + 'BaseUrl'] = url;
        }
        const skip = window.prompt('Skip these domains and their subdomains (comma-separated, optional)', excludedDomains.join(', '));
        if (skip === null) return;
        next.excludedDomains = skip.toLowerCase().split(',').map(d => d.trim().replace(/^\.+|\.+$/g, '')).filter(Boolean);
        if (next.excludedDomains.some(d => !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(d))) {
            return notifyManual('Enter domain names without URLs or wildcards. Nothing saved.');
        }
        GM_setValue(PROFILE_KEY, next);
        notifyManual('Addresses saved. Reload the page. Optional library connections are managed separately.');
    });
    if (!radarrBaseUrl || !sonarrBaseUrl) return;
    if (!savedProfile) GM_setValue(PROFILE_KEY, { radarrBaseUrl, sonarrBaseUrl, excludedDomains });

    // These are supplied only by the trusted core on an IMDb title page.
    const TYPE_KEY = 'imdbRs.titleTypes.v1';
    const TYPE_TTL = 90 * 24 * 60 * 60_000;
    let titleTypes;
    function getTitleType(id) {
        titleTypes ??= GM_getValue(TYPE_KEY, {});
        const entry = titleTypes?.[id];
        if (entry && Date.now() - entry.at < TYPE_TTL && Date.now() >= entry.at) return entry.type;
    }

    function rememberTitleType(id, type) {
        if (!/^(?:.+\.)?imdb\.com$/.test(hostname) || !/^tt\d+$/.test(id) || !['movie', 'tv'].includes(type)) return;
        const now = Date.now();
        const entries = Object.entries(GM_getValue(TYPE_KEY, {}) || {})
            .filter(([key, row]) => key !== id && row?.at <= now && now - row.at < TYPE_TTL);
        titleTypes = Object.fromEntries(entries.slice(-499));
        titleTypes[id] = { type, at: now };
        GM_setValue(TYPE_KEY, titleTypes);
    }

    const AMBIGUOUS_BEHAVIOR_KEY = 'imdbRsLoader.ambiguousBehavior.v1';
    const storedAmbiguousBehavior = GM_getValue(AMBIGUOUS_BEHAVIOR_KEY, 'both');
    const libraryTypes = ['movie', 'tv'];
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
        const cached = GM_getValue(cacheKey, null);
        if (cached?.revision === connection.revision && cached.baseUrl === connection.baseUrl && Array.isArray(cached.rows)
            && Date.now() - cached.at >= 0 && Date.now() - cached.at < LIBRARY_TTL) {
            return Promise.resolve({ state: 'ready', rows: cached.rows, at: cached.at });
        }
        if (Date.now() - (connection.failedAt || 0) < 60_000) {
            return Promise.resolve({ state: 'unavailable' });
        }
        // Check shared storage even if this tab has not regained focus yet.
        const current = () => libraryStates.get(type) === connection && isCurrent(type, connection);
        const request = new Promise(resolve => {
            const fail = () => {
                if (current()) connection.failedAt = Date.now();
                resolve({ state: 'unavailable' });
            };
            try {
                const base = serviceUrl(connection.baseUrl);
                if (!base) { fail(); return; }
                const url = base + '/api/v3/' + (type === 'tv' ? 'series' : 'movie');
                GM_xmlhttpRequest({
                    method: 'GET', url, timeout: 30_000, redirect: 'error', anonymous: true,
                    headers: { 'X-Api-Key': connection.apiKey, Accept: 'application/json' },
                    onload(response) {
                        try {
                            if (!current()) { resolve({ state: 'unavailable' }); return; }
                            if (response.status !== 200) { fail(); return; }
                            const data = JSON.parse(response.responseText);
                            if (!Array.isArray(data) || data.some(item => !item || !Number.isInteger(item.id) || item.id <= 0)) { fail(); return; }
                            // Never persist paths, artwork, or API credentials in the library cache.
                            const rows = data.map(item => ({
                                id: item.id, imdbId: item.imdbId || '', tmdbId: item.tmdbId || 0,
                                tvdbId: item.tvdbId || 0, titleSlug: item.titleSlug || '',
                                monitored: item.monitored === true,
                                hasFile: type === 'movie' ? item.hasFile === true : (item.statistics?.episodeFileCount || 0) > 0
                            }));
                            if (!current()) { resolve({ state: 'unavailable' }); return; }
                            const { baseUrl, revision } = connection;
                            GM_setValue(cacheKey, { baseUrl, revision, at: Date.now(), rows });
                            connection.failedAt = 0;
                            resolve({ state: 'ready', rows });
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
        sonarrBaseUrl, radarrBaseUrl,
        ambiguousImdbBehavior: ['both', 'radarr', 'sonarr'].includes(storedAmbiguousBehavior)
            ? storedAmbiguousBehavior
            : 'both',
        excludedDomains,
        getTitleType, rememberTitleType, refreshLibrary,
        // Keep credential entry out of third-party sites. The menu remains available everywhere.
        configureLibrary: ['127.0.0.1', 'localhost', '[::1]'].includes(hostname) ? configureLibrary : undefined,
        resetTitleCache() { titleTypes = undefined; },
        checkForUpdate: () => checkForSharedCoreUpdate({ manual: true }),
        readLibrary
    });

    // The raw.githubusercontent.com edge can serve an older branch revision for
    // several minutes. GitHub's contents API with the raw media type resolves
    // the current branch ref directly.
    const SHARED_SCRIPT_URL = 'https://api.github.com/repos/gusthedev/imdb-radarr-sonarr-userscript/contents/imdb-radarr-sonarr.user.js?ref=main';
    const UPDATE_INTERVAL = 60 * 60 * 1000;
    const REQUEST_TIMEOUT = 15_000;
    const INSTANCE_KEY = Symbol.for('shared.imdb.radarr.sonarr.instance');
    const STORAGE = Object.freeze({
        source: 'imdbRsLoader.sharedCore.source.v2',
        fallbackSource: 'imdbRsLoader.sharedCore.fallbackSource.v2',
        startedSignature: 'imdbRsLoader.sharedCore.startedSignature.v2',
        etag: 'imdbRsLoader.sharedCore.etag.v2',
        lastAttempt: 'imdbRsLoader.sharedCore.lastAttempt.v2',
        rejectedSignature: 'imdbRsLoader.sharedCore.rejectedSignature.v2',
        ambiguousBehavior: AMBIGUOUS_BEHAVIOR_KEY
    });

    let activeSource = '';
    let priorRollback = '';
    let updateInFlight = false;

    function metadataValue(source, key) {
        const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return String(source || '').match(new RegExp(`^//\\s*@${escapedKey}\\s+(.+?)\\s*$`, 'm'))?.[1] || '';
    }

    function sharedCoreVersion(source) {
        return metadataValue(source, 'version') || 'unknown version';
    }

    function isValidSharedCore(source) {
        if (typeof source !== 'string' || source.length < 1_000 || source.length > 500_000) return false;
        if (metadataValue(source, 'name') !== 'IMDb to Radarr/Sonarr (Shared Core)') return false;
        if (metadataValue(source, 'namespace') !== 'shared.imdb.radarr.sonarr') return false;
        if (!/^\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(metadataValue(source, 'version'))) return false;
        if (!source.includes('globalThis.IMDB_RS_CONFIG')) return false;

        try {
            new Function(source);
            return true;
        } catch {
            return false;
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

    function readCachedSource(key, label) {
        const source = GM_getValue(key, '');
        if (isValidSharedCore(source)) return source;
        if (source) {
            GM_deleteValue(key);
            console.warn(`[IMDb to Radarr/Sonarr loader] Discarded an invalid cached ${label}.`);
        }
        return '';
    }

    function readCachedSources() {
        const primary = readCachedSource(STORAGE.source, 'shared core');
        if (!primary) GM_deleteValue(STORAGE.etag);
        const fallback = readCachedSource(STORAGE.fallbackSource, 'fallback core');
        return { primary, fallback: fallback === primary ? '' : fallback };
    }

    // Callers validate source when reading the cache or receiving an update.
    function executeSharedCore(source) {
        if (globalThis[INSTANCE_KEY]) return true;
        if (activeSource) return false;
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
        activeSource = source;
        // Share successful starts across tabs. Only hash on first start after
        // a download or when checking a previously rejected source.
        const rejected = GM_getValue(STORAGE.rejectedSignature, '');
        const started = GM_getValue(STORAGE.startedSignature, '');
        if (rejected || !started) {
            const signature = sourceSignature(source);
            if (rejected === signature) GM_deleteValue(STORAGE.rejectedSignature);
            if (signature !== started) GM_setValue(STORAGE.startedSignature, signature);
        }
        return true;
    }

    function startCachedCore() {
        const primary = readCachedSource(STORAGE.source, 'shared core');
        if (primary && executeSharedCore(primary)) return;
        GM_deleteValue(STORAGE.startedSignature);
        if (primary) {
            GM_deleteValue(STORAGE.source);
            GM_deleteValue(STORAGE.etag);
        }
        const fallback = readCachedSource(STORAGE.fallbackSource, 'fallback core');
        if (fallback && fallback !== primary && executeSharedCore(fallback)) {
            GM_setValue(STORAGE.source, fallback);
            GM_deleteValue(STORAGE.fallbackSource);
            GM_deleteValue(STORAGE.etag);
            console.warn(`[IMDb to Radarr/Sonarr loader] Restored shared core ${sharedCoreVersion(fallback)}.`);
        } else if (fallback) {
            GM_deleteValue(STORAGE.fallbackSource);
        }
    }

    function responseHeader(response, headerName) {
        const target = headerName.toLowerCase();
        for (const line of String(response.responseHeaders || '').split(/\r?\n/)) {
            const separator = line.indexOf(':');
            if (separator < 0 || line.slice(0, separator).trim().toLowerCase() !== target) continue;
            return line.slice(separator + 1).trim();
        }
        return '';
    }

    function notifyManual(message) {
        window.alert(`[IMDb to Radarr/Sonarr loader] ${message}`);
    }

    function stageRollback(primary, fallback, nextSource, rejected) {
        // A second download before reload must preserve the last working core.
        if (primary && (primary === activeSource ||
            GM_getValue(STORAGE.startedSignature, '') === sourceSignature(primary))) {
            priorRollback = fallback;
            GM_setValue(STORAGE.fallbackSource, primary);
        } else if (nextSource === fallback) {
            // The pending release was withdrawn before it ran.
            if (priorRollback && priorRollback !== nextSource && sourceSignature(priorRollback) !== rejected) {
                GM_setValue(STORAGE.fallbackSource, priorRollback);
            } else GM_deleteValue(STORAGE.fallbackSource);
        }
        if (nextSource === activeSource) GM_setValue(STORAGE.startedSignature, sourceSignature(nextSource));
        else GM_deleteValue(STORAGE.startedSignature);
    }

    function checkForSharedCoreUpdate({ manual = false } = {}) {
        if (updateInFlight) {
            if (manual) notifyManual('An update check is already running.');
            return;
        }

        updateInFlight = true;
        const attempt = Math.max(Date.now(), (Number(GM_getValue(STORAGE.lastAttempt, 0)) || 0) + 1);
        GM_setValue(STORAGE.lastAttempt, attempt);

        const { primary, fallback } = readCachedSources();
        const previousSource = primary || fallback;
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

        function fail(message, error) {
            updateInFlight = false;
            const suffix = activeSource || previousSource ? ' The cached core remains active.' : '';
            console.warn(`[IMDb to Radarr/Sonarr loader] ${message}${suffix}`, error || '');
            if (manual) notifyManual(`${message}${suffix}`);
        }

        GM_xmlhttpRequest({
            method: 'GET',
            url: manual ? `${SHARED_SCRIPT_URL}&tm_refresh=${Date.now()}` : SHARED_SCRIPT_URL,
            headers,
            timeout: REQUEST_TIMEOUT,
            onload(response) {
                updateInFlight = false;

                // Ignore replies superseded by another tab or a rollback. With
                // two cold starts, let the first successful response fill the empty cache.
                if (GM_getValue(STORAGE.source, '') !== primary ||
                    (previousSource && GM_getValue(STORAGE.lastAttempt, 0) !== attempt)) {
                    if (!activeSource) startCachedCore();
                    if (manual) notifyManual('Another tab changed the shared core or started a newer check. Check shared-core status.');
                    return;
                }

                if (response.status === 304 && previousSource) {
                    if (!activeSource) executeSharedCore(previousSource);
                    if (manual) notifyManual(`The shared core is current (${sharedCoreVersion(previousSource)}).`);
                    return;
                }
                if (response.status !== 200) {
                    fail(`GitHub returned HTTP ${response.status}.`);
                    return;
                }

                const nextSource = response.responseText;
                if (!isValidSharedCore(nextSource)) {
                    fail('GitHub returned an invalid shared core; it was not saved.');
                    return;
                }

                const version = sharedCoreVersion(nextSource);
                const rejected = GM_getValue(STORAGE.rejectedSignature, '');
                if (rejected && sourceSignature(nextSource) === rejected) {
                    fail(`Shared core ${version} failed to start previously and was not saved again.`);
                    return;
                }

                const changed = nextSource !== previousSource;
                let executedNow = false;
                if (!activeSource && !previousSource) {
                    if (!executeSharedCore(nextSource)) {
                        fail(`Shared core ${version} could not start and was not saved.`);
                        return;
                    }
                    executedNow = true;
                }
                if (changed && !executedNow) stageRollback(primary, fallback, nextSource, rejected);
                GM_setValue(STORAGE.source, nextSource);
                const nextEtag = responseHeader(response, 'etag');
                if (nextEtag) GM_setValue(STORAGE.etag, nextEtag);
                else GM_deleteValue(STORAGE.etag);

                if (manual) {
                    notifyManual(executedNow
                        ? `Shared core ${version} was saved and started.`
                        : changed
                        ? `Shared core ${version} was saved. Reload the page to use it.`
                        : `The shared core is current (${version}).`);
                } else if (changed && previousSource) {
                    console.info(`[IMDb to Radarr/Sonarr loader] Shared core ${version} cached for the next page load.`);
                }
            },
            onerror(error) {
                fail('The shared core update check failed.', error);
            },
            ontimeout() {
                fail('The shared core update check timed out.');
            }
        });
    }

    GM_registerMenuCommand('Check for shared-core updates now', () => {
        checkForSharedCoreUpdate({ manual: true });
    });

    GM_registerMenuCommand('Show shared-core status', () => {
        const { primary, fallback } = readCachedSources();
        const lastAttempt = Number(GM_getValue(STORAGE.lastAttempt, 0)) || 0;
        notifyManual([
            `Active: ${globalThis[INSTANCE_KEY]?.version || (activeSource ? sharedCoreVersion(activeSource) : 'none')}`,
            `Cached: ${primary ? sharedCoreVersion(primary) : 'none'}`,
            `Rollback: ${fallback ? sharedCoreVersion(fallback) : 'none'}`,
            `Ambiguous IMDb: ${GM_getValue(STORAGE.ambiguousBehavior, globalThis.IMDB_RS_CONFIG.ambiguousImdbBehavior)}`,
            `Last update check: ${lastAttempt ? new Date(lastAttempt).toLocaleString() : 'never'}`
        ].join('\n'));
    });

    GM_registerMenuCommand('Cycle ambiguous IMDb action', () => {
        const values = ['both', 'radarr', 'sonarr'];
        const current = GM_getValue(STORAGE.ambiguousBehavior, globalThis.IMDB_RS_CONFIG.ambiguousImdbBehavior);
        const next = values[(values.indexOf(current) + 1) % values.length];
        GM_setValue(STORAGE.ambiguousBehavior, next);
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

    function invalidateLibrary(types, settings = {}) {
        // A distinct token also covers same-URL key rotations and back-to-back refreshes.
        for (const type of types) {
            settings[`imdbRs.library.${type}.revision`] = Date.now() + '-' + Math.random();
        }
        if (typeof GM_setValues === 'function') {
            GM_setValues(settings);
        } else {
            // Earlier managers lack batch writes. Clear the key before changing its host.
            for (const type of types) {
                const prefix = `imdbRs.library.${type}`;
                if (Object.hasOwn(settings, prefix + '.url')) GM_setValue(prefix + '.key', '');
            }
            for (const [key, value] of Object.entries(settings)) GM_setValue(key, value);
        }
        for (const type of types) {
            GM_deleteValue(libraryCacheKey(type));
            GM_deleteValue(`imdbRs.library.${type}.cache.v1`);
        }
        syncLibraryStatus();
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
                notifyManual('Use an HTTP(S) base URL without credentials, query, or fragment.'); return;
            }
            const keep = url === current.baseUrl && current.apiKey;
            const key = url ? window.prompt(`${name} API key${keep ? ' (blank keeps current key)' : ''}:`, '') : '';
            if (key === null) return;
            const apiKey = key.trim() || keep || '';
            if (url && !apiKey) { notifyManual(`Enter a key for the new ${name} address. Nothing saved.`); return; }
            if (url === current.baseUrl && apiKey === current.apiKey) continue;
            changed.push(type);
            settings[`imdbRs.library.${type}.url`] = url;
            settings[`imdbRs.library.${type}.key`] = apiKey;
        }
        // A prompt can stay open while another tab replaces the credentials.
        for (const [type, state] of original) {
            if (!isCurrent(type, state)) return notifyManual('Library settings changed in another tab. Nothing saved. Try again.');
        }
        if (changed.length) invalidateLibrary(changed, settings);
        notifyManual('Library-status settings saved.');
    }
    GM_registerMenuCommand('Configure library status', configureLibrary);

    function refreshLibrary() {
        invalidateLibrary(libraryTypes);
    }
    GM_registerMenuCommand('Refresh library status', refreshLibrary);

    startCachedCore();

    const lastAttempt = Number(GM_getValue(STORAGE.lastAttempt, 0)) || 0;
    // A recent failed request must never strand a page without a core. When
    // nothing initialized, recover immediately; only throttle background
    // update checks while a working core is already active.
    if (!globalThis[INSTANCE_KEY] || Date.now() - lastAttempt >= UPDATE_INTERVAL) {
        checkForSharedCoreUpdate();
    }
})();
