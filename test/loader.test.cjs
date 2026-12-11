const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const loaderSource = fs.readFileSync(
    path.join(__dirname, '..', 'imdb-radarr-sonarr-loader.example.user.js'),
    'utf8'
);

const STORAGE = {
    source: 'imdbRsLoader.sharedCore.source.v2',
    fallback: 'imdbRsLoader.sharedCore.fallbackSource.v2',
    etag: 'imdbRsLoader.sharedCore.etag.v2',
    lastAttempt: 'imdbRsLoader.sharedCore.lastAttempt.v2',
    rejected: 'imdbRsLoader.sharedCore.rejectedSignature.v2',
    ambiguous: 'imdbRsLoader.ambiguousBehavior.v1'
};

function core(version, body = '', initialize = true) {
    return `// ==UserScript==
// @name         IMDb to Radarr/Sonarr (Shared Core)
// @namespace    shared.imdb.radarr.sonarr
// @version      ${version}
// @description  Loader fixture
// ${'validated fixture '.repeat(70)}
// ==/UserScript==
void globalThis.IMDB_RS_CONFIG;
globalThis.__coreRuns = [...(globalThis.__coreRuns || []), '${version}'];
${body}
${initialize ? `globalThis[Symbol.for('shared.imdb.radarr.sonarr.instance')] = { version: '${version}' };` : ''}`;
}

function runLoader({ storageValues = {}, response = null, requestFailure = '', hostname = 'www.google.com' } = {}) {
    const storage = new Map(Object.entries(storageValues));
    const requests = [];
    const menus = new Map();
    const alerts = [];
    let syntaxChecks = 0;
    const context = {
        Function: function (source) { syntaxChecks++; return new Function(source); },
        Date,
        URL,
        location: { hostname },
        console: { error() {}, info() {}, warn() {} },
        window: { alert: message => alerts.push(String(message)) },
        GM_getValue: (key, fallback) => storage.has(key) ? storage.get(key) : fallback,
        GM_setValue: (key, value) => storage.set(key, value),
        GM_deleteValue: key => storage.delete(key),
        GM_registerMenuCommand: (label, callback) => menus.set(label, callback),
        GM_xmlhttpRequest(request) {
            requests.push(request);
            if (requestFailure === 'network') request.onerror(new Error('offline'));
            else if (requestFailure === 'timeout') request.ontimeout();
            else if (response) request.onload(response);
        }
    };
    context.globalThis = context;
    vm.runInNewContext(loaderSource, context, { filename: 'loader.user.js' });
    return { alerts, context, menus, requests, storage, syntaxChecks: () => syntaxChecks };
}

test('loader metadata allows IMDb title pages', () => {
    assert.doesNotMatch(loaderSource, /^\/\/\s*@exclude\s+\*:\/\/\*?\.?imdb\.com\//m);
});

test('loader leaves X and Twitter inactive even with an old cached core', () => {
    for (const hostname of ['x.com', 'www.x.com', 'twitter.com', 'mobile.twitter.com']) {
        const cached = core('5.6.6');
        const h = runLoader({ hostname, storageValues: { [STORAGE.source]: cached } });
        assert.equal(h.context.__coreRuns, undefined);
        assert.equal(h.requests.length, 0);
        assert.equal(h.menus.size, 0);
        assert.equal(h.storage.size, 1);
        assert.equal(h.storage.get(STORAGE.source), cached);
    }
});

test('loader fetches the current branch through GitHub API raw media', () => {
    assert.match(loaderSource, /api\.github\.com\/repos\/gusthedev\/imdb-radarr-sonarr-userscript\/contents\/imdb-radarr-sonarr\.user\.js\?ref=main/);
    assert.match(loaderSource, /Accept: 'application\/vnd\.github\.raw\+json'/);
    assert.doesNotMatch(loaderSource, /const SHARED_SCRIPT_URL = 'https:\/\/raw\.githubusercontent\.com/);
});

test('cold install validates, caches, and starts the core', () => {
    const next = core('5.4.0');
    const harness = runLoader({
        response: { status: 200, responseText: next, responseHeaders: 'etag: "540"\r\n' }
    });
    assert.deepEqual(Array.from(harness.context.__coreRuns), ['5.4.0']);
    assert.equal(harness.storage.get(STORAGE.source), next);
    assert.equal(harness.storage.get(STORAGE.etag), '"540"');
});

test('fresh cache starts synchronously without a request', () => {
    const current = core('5.3.5');
    const harness = runLoader({
        storageValues: { [STORAGE.source]: current, [STORAGE.lastAttempt]: Date.now() }
    });
    assert.deepEqual(Array.from(harness.context.__coreRuns), ['5.3.5']);
    assert.equal(harness.requests.length, 0);
});

test('missing core retries immediately despite a recent failed attempt', () => {
    const next = core('5.4.1');
    const harness = runLoader({
        storageValues: { [STORAGE.lastAttempt]: Date.now() },
        response: { status: 200, responseText: next, responseHeaders: 'etag: "541"\r\n' }
    });
    assert.equal(harness.requests.length, 1);
    assert.deepEqual(Array.from(harness.context.__coreRuns), ['5.4.1']);
    assert.equal(harness.storage.get(STORAGE.source), next);
});

test('loader 1.4 migrates past the legacy core cache immediately', () => {
    const legacy = core('5.4.1');
    const next = core('5.5.0');
    const harness = runLoader({
        storageValues: {
            'imdbRsLoader.sharedCore.source.v1': legacy,
            'imdbRsLoader.sharedCore.lastAttempt.v1': Date.now()
        },
        response: { status: 200, responseText: next, responseHeaders: 'etag: "550"\r\n' }
    });
    assert.equal(harness.requests.length, 1);
    assert.deepEqual(Array.from(harness.context.__coreRuns), ['5.5.0']);
    assert.equal(harness.storage.get(STORAGE.source), next);
});

test('warm update is saved with rollback without double execution', () => {
    const current = core('5.3.5');
    const next = core('5.4.0');
    const harness = runLoader({
        storageValues: { [STORAGE.source]: current, [STORAGE.etag]: '"535"', [STORAGE.lastAttempt]: 0 },
        response: { status: 200, responseText: next, responseHeaders: 'etag: "540"\r\n' }
    });
    assert.deepEqual(Array.from(harness.context.__coreRuns), ['5.3.5']);
    assert.equal(harness.storage.get(STORAGE.source), next);
    assert.equal(harness.storage.get(STORAGE.fallback), current);
});

test('runtime failure restores the rollback core', () => {
    const broken = core('5.4.0', "throw new Error('broken');");
    const fallback = core('5.3.5');
    const harness = runLoader({
        storageValues: {
            [STORAGE.source]: broken,
            [STORAGE.fallback]: fallback,
            [STORAGE.lastAttempt]: Date.now()
        }
    });
    assert.deepEqual(Array.from(harness.context.__coreRuns), ['5.4.0', '5.3.5']);
    assert.equal(harness.storage.get(STORAGE.source), fallback);
    assert.equal(harness.storage.has(STORAGE.fallback), false);
    assert.equal(harness.storage.has(STORAGE.rejected), true);
});

test('manual update bypasses caches and status reports all slots', () => {
    const current = core('5.3.5');
    const harness = runLoader({
        storageValues: { [STORAGE.source]: current, [STORAGE.etag]: '"535"', [STORAGE.lastAttempt]: Date.now() }
    });
    harness.menus.get('Check for shared-core updates now')();
    const request = harness.requests.at(-1);
    assert.match(request.url, /[?&]tm_refresh=\d+$/);
    assert.equal(request.headers['Cache-Control'], 'no-cache');
    request.onload({ status: 304, responseHeaders: '' });
    harness.menus.get('Show shared-core status')();
    assert.match(harness.alerts.at(-1), /Active: 5\.3\.5/);
    assert.match(harness.alerts.at(-1), /Cached: 5\.3\.5/);
});

test('ambiguous IMDb preference cycles and persists', () => {
    const current = core('5.3.5');
    const harness = runLoader({
        storageValues: { [STORAGE.source]: current, [STORAGE.lastAttempt]: Date.now() }
    });
    harness.menus.get('Cycle ambiguous IMDb action')();
    assert.equal(harness.storage.get(STORAGE.ambiguous), 'radarr');
    assert.match(harness.alerts.at(-1), /radarr/);
    harness.menus.get('Cycle ambiguous IMDb action')();
    assert.equal(harness.storage.get(STORAGE.ambiguous), 'sonarr');
    harness.menus.get('Show shared-core status')();
    assert.match(harness.alerts.at(-1), /Ambiguous IMDb: sonarr/);
});

test('network failure retains the cached core', () => {
    const current = core('5.3.5');
    const harness = runLoader({
        storageValues: { [STORAGE.source]: current, [STORAGE.lastAttempt]: 0 },
        requestFailure: 'network'
    });
    assert.deepEqual(Array.from(harness.context.__coreRuns), ['5.3.5']);
    assert.equal(harness.storage.get(STORAGE.source), current);
});

test('a silent non-initializing core is rejected', () => {
    const broken = core('5.4.0', '', false);
    const harness = runLoader({
        storageValues: { [STORAGE.source]: broken, [STORAGE.lastAttempt]: Date.now() }
    });
    assert.deepEqual(Array.from(harness.context.__coreRuns), ['5.4.0']);
    assert.equal(harness.storage.has(STORAGE.source), false);
});


test('a rejected update remains rejected after another page starts the restored core', () => {
    const broken = core('9.0.0', "throw new Error('broken');");
    const good = core('8.0.0');
    const first = runLoader({ storageValues: {
        [STORAGE.source]: broken, [STORAGE.fallback]: good, [STORAGE.lastAttempt]: Date.now()
    }});
    const rejected = first.storage.get(STORAGE.rejected);
    assert.ok(rejected);
    const second = runLoader({ storageValues: { ...Object.fromEntries(first.storage), [STORAGE.lastAttempt]: 0 },
        response: { status: 200, responseText: broken, responseHeaders: '' }
    });
    assert.equal(second.storage.get(STORAGE.source), good);
    assert.equal(second.storage.get(STORAGE.rejected), rejected);
});


test('library requests are read-only, coalesced, sanitized, and cached across page loads', async () => {
    const config = { [STORAGE.source]: core('8.0.0'), [STORAGE.lastAttempt]: Date.now(),
        'imdbRs.library.movie.url': 'https://radarr.example.com', 'imdbRs.library.movie.key': 'local-test-key' };
    const harness = runLoader({ storageValues: config });
    const first = harness.context.IMDB_RS_CONFIG.readLibrary('movie');
    const second = harness.context.IMDB_RS_CONFIG.readLibrary('movie');
    assert.equal(harness.requests.length, 1);
    assert.equal(first, second);
    const request = harness.requests[0];
    assert.equal(request.method, 'GET');
    assert.equal(request.url, 'https://radarr.example.com/api/v3/movie');
    assert.equal(request.headers['X-Api-Key'], 'local-test-key');
    request.onload({ status: 200, responseText: JSON.stringify([{ id: 7, tmdbId: 123, titleSlug: 'film', path: '/private', apiKey: 'secret', hasFile: true }]) });
    const result = await first;
    assert.equal(result.rows[0].tmdbId, 123);
    assert.equal(result.rows[0].path, undefined);
    assert.equal(result.rows[0].apiKey, undefined);
    const next = runLoader({ storageValues: Object.fromEntries(harness.storage) });
    const cached = await next.context.IMDB_RS_CONFIG.readLibrary('movie');
    assert.equal(cached.state, 'ready');
    assert.equal(cached.at, harness.storage.get('imdbRs.library.movie.cache.v1').at);
    assert.equal(next.requests.length, 0);
});

test('offline and login HTML responses are unknown, never an empty library', async () => {
    const harness = runLoader({ storageValues: { [STORAGE.source]: core('8.0.0'), [STORAGE.lastAttempt]: Date.now(),
        'imdbRs.library.tv.url': 'https://sonarr.example.com', 'imdbRs.library.tv.key': 'local-test-key' } });
    const read = harness.context.IMDB_RS_CONFIG.readLibrary('tv');
    harness.requests[0].onload({ status: 200, responseText: '<html>Login required</html>' });
    assert.equal((await read).state, 'unavailable');
    assert.equal((await harness.context.IMDB_RS_CONFIG.readLibrary('tv')).state, 'unavailable');
    assert.equal(harness.requests.length, 1);
});

test('manual refresh replaces pending loader reads and prevents stale cache writes', async () => {
    const cacheKey = 'imdbRs.library.movie.cache.v1';
    const h = runLoader({ storageValues: { [STORAGE.source]: core('8.0.0'), [STORAGE.lastAttempt]: Date.now(),
        'imdbRs.library.movie.url': 'https://radarr.example.com', 'imdbRs.library.movie.key': 'local-test-key' } });
    const read = () => h.context.IMDB_RS_CONFIG.readLibrary('movie');
    const old = read();
    h.menus.get('Refresh library status')();
    const fresh = read();
    assert.notEqual(fresh, old, 'manual refresh must not reuse the old promise');
    assert.equal(h.requests.length, 2);
    h.requests[0].onload({ status: 200, responseText: '[{"id":1}]' });
    await old;
    assert.equal(h.storage.has(cacheKey), false, 'old response must not repopulate the cache');
    assert.equal(read(), fresh, 'old cleanup must not remove the fresh pending request');
    h.requests[1].onload({ status: 200, responseText: '[{"id":2}]' });
    await fresh;
    assert.equal(h.storage.get(cacheKey).rows[0].id, 2);
});

test('warm startup validates cached source only once', () => {
    const h = runLoader({ storageValues: { [STORAGE.source]: core('9.0.0'), [STORAGE.fallback]: core('8.9.0'),
        [STORAGE.lastAttempt]: Date.now() } });
    assert.equal(h.syntaxChecks(), 1);
    assert.equal(h.requests.length, 0);
});

test('excluded sites skip all loader work and preserve the good cached core', () => {
    const source = core('5.6.13');
    const h = runLoader({ hostname: 'www.example.com.', storageValues: { [STORAGE.source]: source } });
    assert.equal(h.syntaxChecks(), 0);
    assert.equal(h.requests.length, 0);
    assert.equal(h.menus.size, 0);
    assert.equal(h.storage.get(STORAGE.source), source);
});

test('type memory only accepts IMDb title IDs confirmed on IMDb and expires after 90 days', () => {
    const key = 'imdbRs.titleTypes.v1';
    const storageValues = { [STORAGE.source]: core('5.7.0'), [STORAGE.lastAttempt]: Date.now(),
        [key]: { tt8: { type: 'tv', at: Date.now() - 90 * 86400000 } } };
    const h = runLoader({ hostname: 'www.imdb.com', storageValues });
    const config = h.context.IMDB_RS_CONFIG;
    assert.equal(config.getTitleType('tt8'), undefined);
    config.rememberTitleType('Title', 'movie');
    config.rememberTitleType('tt6', 'unknown');
    config.rememberTitleType('tt7', 'movie');
    assert.deepEqual(Object.keys(h.storage.get(key)), ['tt7']);
    assert.deepEqual(Object.keys(h.storage.get(key).tt7).sort(), ['at', 'type']);
    const search = runLoader({ hostname: 'notimdb.com', storageValues: Object.fromEntries(h.storage) });
    search.context.IMDB_RS_CONFIG.rememberTitleType('tt7', 'tv');
    assert.equal(search.context.IMDB_RS_CONFIG.getTitleType('tt7'), 'movie');
    assert.equal(search.requests.length, 0);
});

test('type memory evicts the oldest ID when full', () => {
    const key = 'imdbRs.titleTypes.v1';
    const rows = Array.from({ length: 500 }, (_, i) => ['tt' + i, { type: 'movie', at: Date.now() }]);
    const h = runLoader({ hostname: 'imdb.com', storageValues: { [key]: Object.fromEntries(rows) } });
    const config = h.context.IMDB_RS_CONFIG;
    config.rememberTitleType('tt501', 'tv');
    assert.equal(config.getTitleType('tt0'), undefined);
    assert.equal(config.getTitleType('tt501'), 'tv');
    assert.equal(Object.keys(h.storage.get(key)).length, 500);
});

test('configuring two services is atomic and never reuses a key at a new address', () => {
    const url = 'https://radarr.example.com';
    const urlKey = 'imdbRs.library.movie.url', secretKey = 'imdbRs.library.movie.key';
    const h = runLoader({ storageValues: { [urlKey]: url, [secretKey]: 'first',
        [STORAGE.source]: core('5.7.0'), [STORAGE.lastAttempt]: Date.now() } });
    const configure = (...inputs) => {
        h.context.window.prompt = () => inputs.shift();
        h.menus.get('Configure library status')();
    };
    configure(url, 'changed', null);
    assert.equal(h.storage.get(secretKey), 'first');
    configure('https://other.example.com', '');
    assert.match(h.alerts.at(-1), /Nothing saved/);
    assert.equal(h.storage.get(urlKey), url);
    configure(url, '', 'https://sonarr.example.com', 'second');
    assert.equal(h.storage.get(secretKey), 'first');
    assert.equal(h.storage.get('imdbRs.library.tv.key'), 'second');
});

test('the in-page update action uses the same manual cache bypass as the menu', () => {
    const h = runLoader({ storageValues: { [STORAGE.source]: core('5.6.13'), [STORAGE.lastAttempt]: Date.now(),
        [STORAGE.etag]: 'before' }, response: { status: 200, responseText: core('5.7.0') } });
    h.context.IMDB_RS_CONFIG.checkForUpdate();
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].headers['If-None-Match'], undefined);
    assert.match(h.storage.get(STORAGE.source), /5\.7\.0/);
    assert.match(h.alerts.at(-1), /5\.7\.0/);
});

test('only a local page can expose the setup command and it uses the existing prompt flow', () => {
    for (const hostname of ['www.google.com', 'localhost.example.org', '127.0.0.1', 'localhost']) {
        const h = runLoader({ hostname });
        const configure = h.context.IMDB_RS_CONFIG.configureLibrary;
        if (['localhost', '127.0.0.1'].includes(hostname)) {
            assert.equal(configure, h.menus.get('Configure library status'));
            const defaults = [];
            h.context.window.prompt = (label, initial) => {
                defaults.push(initial);
                return label.includes('API key') ? 'fake' : initial;
            };
            configure();
            assert.deepEqual(defaults, ['https://radarr.example.com', '', 'https://sonarr.example.com', '']);
        } else assert.equal(configure, undefined);
    }
});
