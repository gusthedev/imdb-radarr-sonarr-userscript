const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const loaderSource = fs.readFileSync(
    path.join(__dirname, '..', 'imdb-radarr-sonarr-loader.user.js'),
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

const profileKey = 'imdbRsLoader.profile.v1';
const profile = {
    radarrBaseUrl: 'https://radarr.example.com', sonarrBaseUrl: 'https://sonarr.example.com',
    excludedDomains: ['example.com']
};

function runLoader({ configured = true, storageValues = {}, storage = new Map(Object.entries(storageValues)),
    response = null, requestFailure = '', hostname = 'www.google.com' } = {}) {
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
        GM_getValue: (key, fallback) => storage.has(key) ? storage.get(key) :
            (key === profileKey && configured ? profile : fallback),
        GM_setValue: (key, value) => storage.set(key, value),
        GM_deleteValue: key => storage.delete(key),
        GM_registerMenuCommand: (label, callback) => menus.set(label, callback),
        GM_xmlhttpRequest(request) {
            requests.push(request);
            if (requestFailure === 'throw') throw new Error('denied');
            if (requestFailure === 'network') request.onerror(new Error('offline'));
            else if (requestFailure === 'timeout') request.ontimeout();
            else if (response && requests.length === 1) request.onload(response);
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

test('native updates retain the installed identity and point to the public loader', () => {
    const url = 'https://raw.githubusercontent.com/gusthedev/imdb-radarr-sonarr-userscript/main/imdb-radarr-sonarr-loader.user.js';
    const fields = Object.fromEntries([...loaderSource.matchAll(/^\/\/ @(\w+) +(.+)$/gm)].map(([, k, v]) => [k, v]));
    assert.equal(fields.name, 'IMDb to Radarr/Sonarr (Smart + Global)');
    assert.equal(fields.namespace, 'http://tampermonkey.net/');
    assert.equal(fields.updateURL, url);
    assert.equal(fields.downloadURL, url);
    assert.deepEqual([...loaderSource.matchAll(/^\/\/ @connect +(.+)$/gm)].map(m => m[1]), ['api.github.com']);
});

test('a fresh browser waits for setup and persists both destinations across updates', () => {
    const first = runLoader({ configured: false });
    assert.equal(first.context.IMDB_RS_CONFIG, undefined);
    assert.equal(first.requests.length, 0);
    assert.equal(first.storage.size, 0);
    const answers = ['https://movies.invalid/radarr/', 'http://localhost:8989', '.Private.invalid, '];
    first.context.window.prompt = () => answers.shift();
    first.menus.get('Configure Radarr and Sonarr')();
    const options = { configured: false, storage: first.storage };
    const next = runLoader(options);
    assert.equal(next.context.IMDB_RS_CONFIG.radarrBaseUrl, 'https://movies.invalid/radarr');
    assert.equal(next.context.IMDB_RS_CONFIG.sonarrBaseUrl, 'http://localhost:8989');
    assert.equal(next.requests.length, 1);
    assert.equal(runLoader({ ...options, hostname: 'tv.private.invalid' }).menus.size, 0);
    assert.equal(runLoader({ configured: false }).requests.length, 0);
});

test('address setup is atomic and cannot redirect existing credentials', () => {
    const h = runLoader({ configured: false, storageValues: {
        'imdbRs.library.movie.url': profile.radarrBaseUrl, 'imdbRs.library.movie.key': 'old-secret',
        'imdbRs.library.tv.url': profile.sonarrBaseUrl
    } });
    const saved = h.storage.get(profileKey);
    assert.equal(saved.radarrBaseUrl, profile.radarrBaseUrl);
    assert.equal(saved.sonarrBaseUrl, profile.sonarrBaseUrl);
    assert.equal(JSON.stringify(saved).includes('old-secret'), false);
    const configure = (...answers) => {
        h.context.window.prompt = () => answers.shift();
        h.menus.get('Configure Radarr and Sonarr')();
    };
    for (const invalid of [null, 'file:///tmp', 'https://user:pass@host', 'https://host?key=1', 'https://host#key']) {
        configure('https://new.invalid', invalid, '');
        assert.equal(h.storage.get(profileKey), saved);
    }
    configure('https://new.invalid', profile.sonarrBaseUrl, null);
    assert.equal(h.storage.get(profileKey), saved);
    configure('https://new.invalid', profile.sonarrBaseUrl, '');
    const page = runLoader({ configured: false, storage: h.storage });
    assert.equal(page.context.IMDB_RS_CONFIG.radarrBaseUrl, 'https://new.invalid');
    page.context.IMDB_RS_CONFIG.readLibrary('movie');
    assert.equal(page.requests.at(-1).url, profile.radarrBaseUrl + '/api/v3/movie');
    assert.equal(page.requests.at(-1).headers['X-Api-Key'], 'old-secret');
});

test('an old tab reads fresh address defaults and cannot overwrite settings changed during a prompt', () => {
    const page = runLoader();
    const external = { ...profile, radarrBaseUrl: 'https://other.invalid', excludedDomains: ['new.invalid'] };
    page.storage.set(profileKey, external);
    const defaults = [];
    page.context.window.prompt = (message, value) => {
        defaults.push(value);
        if (defaults.length === 2) page.storage.set(profileKey, profile);
        return value;
    };
    page.menus.get('Configure Radarr and Sonarr')();
    assert.deepEqual(defaults, [external.radarrBaseUrl, profile.sonarrBaseUrl, 'new.invalid']);
    assert.equal(page.storage.get(profileKey), profile);
    assert.match(page.alerts.at(-1), /another tab/);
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
    assert.equal(cached.at, harness.storage.get('imdbRs.library.movie.cache.v2').at);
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
    const cacheKey = 'imdbRs.library.movie.cache.v2';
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

function libraryTabs(type = 'movie') {
    const prefix = 'imdbRs.library.' + type;
    const url = type === 'movie' ? profile.radarrBaseUrl : profile.sonarrBaseUrl;
    const storage = new Map(Object.entries({
        [STORAGE.source]: core('8.0.0'), [STORAGE.lastAttempt]: Date.now(),
        [prefix + '.url']: url, [prefix + '.key']: 'old-key'
    }));
    const tab = () => runLoader({ storage });
    const other = tab();
    const configure = (address, key = '') => {
        const answers = address ? [address, key] : [''];
        if (type === 'movie') answers.push('');
        else answers.unshift('');
        other.context.window.prompt = () => answers.shift();
        other.menus.get('Configure library status')();
    };
    const read = page => page.context.IMDB_RS_CONFIG.readLibrary(type);
    const reply = (request, id) => request.onload({ status: 200, responseText: JSON.stringify([{ id }]) });
    return { url, storage, tab, other, configure, read, reply, cacheKey: prefix + '.cache.v2' };
}

for (const type of ['movie', 'tv']) {
    test(type + ': disabling status in another tab blocks old reads and late cache writes', async () => {
        const { tab, read, configure, storage, cacheKey, reply } = libraryTabs(type);
        const page = tab();
        const pending = read(page);
        configure('');
        reply(page.requests[0], 1);
        assert.equal(storage.has(cacheKey), false);
        assert.notEqual((await pending).state, 'ready');
        const disabled = read(page);
        assert.equal(page.requests.length, 1);
        assert.equal((await disabled).state, 'unconfigured');
    });

    test(type + ': rotating a key in another tab detaches pending work even at the same URL', async () => {
        const { url, storage, tab, configure, read, reply, cacheKey } = libraryTabs(type);
        const page = tab();
        const pending = read(page);
        configure(url, 'fresh-key');
        const fresh = read(page);
        assert.notEqual(fresh, pending);
        assert.equal(page.requests[1].headers['X-Api-Key'], 'fresh-key');
        reply(page.requests[1], 2);
        await fresh;
        reply(page.requests[0], 1);
        assert.notEqual((await pending).state, 'ready');
        assert.equal(storage.get(cacheKey).rows[0].id, 2);
        assert.doesNotMatch(JSON.stringify(storage.get(cacheKey)), /fresh-key|old-key/);
        assert.equal((await read(tab())).rows[0].id, 2);
    });

    test(type + ': a remote refresh invalidates a late reply with unchanged credentials', async () => {
        const { tab, other, storage, read, reply, cacheKey } = libraryTabs(type);
        const page = tab();
        const pending = read(page);
        other.menus.get('Refresh library status')();
        reply(page.requests[0], 1);
        await pending;
        assert.equal(storage.has(cacheKey), false);
        const fresh = read(other);
        assert.equal(other.requests.length, 1);
        reply(other.requests[0], 2);
        assert.equal((await fresh).rows[0].id, 2);
    });
}

test('an old tab honors a new address and key after failure and cannot restore the old key', async () => {
    const { tab, configure, read, reply, storage } = libraryTabs();
    const page = tab();
    const failed = read(page);
    page.requests[0].ontimeout();
    await failed;
    configure('https://new.invalid', 'fresh-key');
    const fresh = read(page);
    assert.equal(page.requests.length, 2);
    assert.equal(page.requests[1].url, 'https://new.invalid/api/v3/movie');
    assert.equal(page.requests[1].headers['X-Api-Key'], 'fresh-key');
    reply(page.requests[1], 2);
    await fresh;
    const defaults = [];
    const answers = ['https://new.invalid', '', ''];
    page.context.window.prompt = (_, value) => { defaults.push(value); return answers.shift(); };
    page.menus.get('Configure library status')();
    assert.equal(defaults[0], 'https://new.invalid');
    assert.equal(storage.get('imdbRs.library.movie.key'), 'fresh-key');
});

test('an outdated settings dialog cannot undo another tab’s key rotation', () => {
    const { url, storage, tab, configure } = libraryTabs();
    const page = tab();
    const answers = [url, 'stale-key', ''];
    page.context.window.prompt = () => {
        if (answers.length === 1) configure(url, 'new-key');
        return answers.shift();
    };
    page.menus.get('Configure library status')();
    assert.equal(storage.get('imdbRs.library.movie.key'), 'new-key');
    assert.match(page.alerts.at(-1), /another tab.*Nothing saved/);
});

test('a newer refresh cannot inherit a delayed failure or be detached by the old cleanup', async () => {
    const { read, tab, reply, other } = libraryTabs();
    const page = tab();
    const old = read(page);
    other.menus.get('Refresh library status')();
    const fresh = read(page);
    assert.notEqual(old, fresh);
    page.requests[0].onerror();
    await old;
    assert.equal(read(page), fresh);
    reply(page.requests[1], 2);
    assert.equal((await fresh).rows[0].id, 2);
});

test('returning to the same settings does not revive work from before a disable and re-enable', async () => {
    const { tab, url, configure, read, reply, storage, cacheKey } = libraryTabs();
    const page = tab();
    const pending = read(page);
    configure('');
    configure(url, 'old-key');
    reply(page.requests[0], 1);
    assert.notEqual((await pending).state, 'ready');
    assert.equal(storage.has(cacheKey), false);
    const before = read(page);
    reply(page.requests[1], 2);
    await before;
    const prior = storage.get(cacheKey);
    configure(url, 'new-key');
    storage.set(cacheKey, prior);
    const next = tab();
    const after = read(next);
    assert.equal(next.requests.length, 1, 'a late stale cache entry must be ignored');
    reply(next.requests[0], 3);
    assert.equal((await after).rows[0].id, 3);
});

test('a tab still running the old loader cannot overwrite the updated cache', async () => {
    const { tab, read, reply, storage, url } = libraryTabs();
    const page = tab();
    const fresh = read(page);
    reply(page.requests[0], 2);
    await fresh;
    storage.set('imdbRs.library.movie.cache.v1', { baseUrl: url, at: Date.now(), rows: [{ id: 1 }] });
    const next = tab();
    assert.equal((await read(next)).rows[0].id, 2);
    assert.equal(next.requests.length, 0);
    next.menus.get('Refresh library status')();
    assert.equal(storage.has('imdbRs.library.movie.cache.v1'), false);
});

test('a page without library lookups registers no extra listeners and reads no keys', async () => {
    const storage = new Map([[STORAGE.source, core('8.0.0')], [STORAGE.lastAttempt, Date.now()]]);
    const reads = [];
    storage.get = key => { reads.push(key); return Map.prototype.get.call(storage, key); };
    const h = runLoader({ storage });
    assert.equal(reads.some(key => key.startsWith('imdbRs.library.')), false);
    const watched = [];
    h.context.GM_addValueChangeListener = key => watched.push(key);
    await h.context.IMDB_RS_CONFIG.readLibrary('movie');
    await h.context.IMDB_RS_CONFIG.readLibrary('tv');
    assert.deepEqual(watched, ['imdbRs.library.movie.revision', 'imdbRs.library.tv.revision']);
});

function beginUpdate(page) {
    const count = page.requests.length;
    page.menus.get('Check for shared-core updates now')();
    assert.equal(page.requests.length, count + 1);
    return page.requests.at(-1);
}

function manualUpdate(page, source) {
    beginUpdate(page).onload({ status: 200, responseText: source, responseHeaders: 'ETag: "next"\r\n' });
}

test('first good startup retires the fallback, old signatures and both legacy sources', () => {
    const current = core('1.1.0');
    const page = runLoader({ storageValues: {
        [STORAGE.source]: current, [STORAGE.fallback]: core('1.0.0'), [STORAGE.lastAttempt]: Date.now(),
        'imdbRsLoader.sharedCore.source.v1': core('0.9.0'),
        'imdbRsLoader.sharedCore.fallbackSource.v1': core('0.8.0'),
        'imdbRsLoader.sharedCore.startedSignature.v2': 'obsolete',
        [STORAGE.etag]: '"current"', [STORAGE.ambiguous]: 'radarr'
    } });
    assert.deepEqual([...page.storage.values()].filter(x => String(x).startsWith('// ==UserScript==')), [current]);
    assert.equal(page.storage.has('imdbRsLoader.sharedCore.startedSignature.v2'), false);
    assert.equal(page.storage.get(STORAGE.etag), '"current"');
    assert.equal(page.storage.get(STORAGE.ambiguous), 'radarr');
    assert.equal(page.syntaxChecks(), 1);
    assert.equal(page.requests.length, 0);
});

test('a corrupt pending download restores the good copy before retiring it', () => {
    const good = core('1.0.0');
    const page = runLoader({ storageValues: {
        [STORAGE.source]: 'not a core', [STORAGE.fallback]: good, [STORAGE.lastAttempt]: Date.now()
    } });
    assert.equal(page.storage.get(STORAGE.source), good);
    assert.equal(page.storage.has(STORAGE.fallback), false);
    assert.deepEqual([...page.context.__coreRuns], ['1.0.0']);
});

test('an unchanged response avoids reparsing and rewriting the active core', () => {
    const source = core('1.0.0');
    const page = runLoader({ storageValues: { [STORAGE.source]: source, [STORAGE.lastAttempt]: 0 } });
    const writes = [];
    const set = page.storage.set.bind(page.storage);
    page.storage.set = (key, value) => { writes.push(key); return set(key, value); };
    page.requests[0].onload({ status: 200, responseText: source, responseHeaders: 'etag: "new"' });
    assert.equal(page.syntaxChecks(), 1);
    assert.ok(!writes.includes(STORAGE.source));
    assert.equal(page.storage.get(STORAGE.etag), '"new"');
});

for (const failure of ['abort', 'throw']) test('the updater can retry after ' + failure, () => {
    const good = core('1.0.0');
    const page = runLoader({ storageValues: { [STORAGE.source]: good, [STORAGE.lastAttempt]: 0 },
        requestFailure: failure });
    if (failure === 'abort') page.requests[0].onabort();
    page.menus.get('Check for shared-core updates now')();
    assert.equal(page.requests.length, 2);
    assert.equal(page.storage.get(STORAGE.source), good);
    if (failure === 'abort') {
        page.requests[0].onerror(new Error('late event'));
        page.menus.get('Check for shared-core updates now')();
        assert.equal(page.requests.length, 2);
    }
});

test('a cold tab can adopt another tab’s successful install when its own request fails', () => {
    const first = runLoader();
    const second = runLoader({ storage: first.storage });
    first.requests[0].onload({ status: 200, responseText: core('1.0.0') });
    second.requests[0].ontimeout();
    assert.deepEqual([...second.context.__coreRuns], ['1.0.0']);
});

test('consecutive downloads before reload keep the running core for offline rollback', () => {
    const good = core('1.0.0');
    const pending = core('1.1.0', "throw new Error('never started');");
    const broken = core('1.2.0', "throw new Error('broken');");
    const page = runLoader({
        storageValues: { [STORAGE.source]: good, [STORAGE.lastAttempt]: 0 },
        response: { status: 200, responseText: pending }
    });
    manualUpdate(page, broken);
    assert.deepEqual(Array.from(page.context.__coreRuns), ['1.0.0']);
    assert.equal(page.storage.get(STORAGE.source), broken);
    page.menus.get('Show shared-core status')();
    assert.match(page.alerts.at(-1), /Rollback: 1\.0\.0/);

    const reload = runLoader({ storageValues: Object.fromEntries(page.storage), requestFailure: 'network' });
    assert.deepEqual(Array.from(reload.context.__coreRuns), ['1.2.0', '1.0.0']);
    assert.equal(reload.storage.get(STORAGE.source), good);
    assert.equal(reload.storage.has(STORAGE.fallback), false);
    assert.equal(reload.storage.has(STORAGE.etag), false);
    assert.ok(reload.storage.get(STORAGE.rejected));
    assert.equal(reload.requests.length, 0);
});

test('a successfully started update becomes the next rollback even after a repeated download', () => {
    const second = core('1.1.0');
    const first = runLoader({ storageValues: { [STORAGE.source]: core('1.0.0'), [STORAGE.lastAttempt]: Date.now() } });
    manualUpdate(first, second);
    const page = runLoader({ storageValues: Object.fromEntries(first.storage) });
    const broken = core('1.2.0', "throw new Error('broken');");
    manualUpdate(page, broken);
    manualUpdate(page, broken);
    assert.deepEqual(Array.from(page.context.__coreRuns), ['1.1.0']);
    assert.equal(page.storage.get(STORAGE.fallback), second);
    const reload = runLoader({ storageValues: Object.fromEntries(page.storage) });
    assert.deepEqual(Array.from(reload.context.__coreRuns), ['1.2.0', '1.1.0']);
    assert.equal(reload.storage.get(STORAGE.source), second);
});

test('another tab can confirm a pending update while an older tab is checking for the next one', () => {
    const page = runLoader({ storageValues: { [STORAGE.source]: core('1.0.0'), [STORAGE.lastAttempt]: Date.now() } });
    const { storage } = page;
    const second = core('1.1.0');
    manualUpdate(page, second);
    const next = beginUpdate(page);
    runLoader({ storage });
    next.onload({ status: 200, responseText: core('1.1.0', 'throw Error("different bytes");') });
    manualUpdate(page, core('1.2.0', '', false));
    assert.equal(storage.get(STORAGE.fallback), second);
    const reload = runLoader({ storage });
    assert.deepEqual([...reload.context.__coreRuns], ['1.2.0', '1.1.0']);
    assert.equal(storage.get(STORAGE.source), second);
});

test('late replies cannot undo a newer download or restore a failed update after rollback', () => {
    const good = core('1.0.0');
    const a = runLoader({ storageValues: { [STORAGE.source]: good, [STORAGE.lastAttempt]: Date.now() } });
    const { storage } = a;
    const b = runLoader({ storage });
    const delayed = beginUpdate(a);
    const broken = core('1.1.0', 'throw Error("broken");');
    manualUpdate(b, broken);
    delayed.onload({ status: 200, responseText: core('1.0.1'), responseHeaders: 'ETag: "late"' });
    assert.equal(storage.get(STORAGE.source), broken);
    assert.equal(storage.get(STORAGE.etag), '"next"');
    const pending = beginUpdate(b);
    runLoader({ storage });
    pending.onload({ status: 200, responseText: core('1.2.0') });
    assert.equal(storage.get(STORAGE.source), good);
    assert.equal(storage.has(STORAGE.fallback), false);
    assert.equal(storage.has(STORAGE.etag), false);
    assert.ok(storage.get(STORAGE.rejected));
});

test('a core throwing after registering its instance cannot block the working rollback', () => {
    const good = core('1.0.0');
    const broken = core('1.1.0') + '\nthrow Error("startup failed");';
    const page = runLoader({ storageValues: {
        [STORAGE.source]: broken, [STORAGE.fallback]: good, [STORAGE.lastAttempt]: Date.now()
    } });
    assert.deepEqual([...page.context.__coreRuns], ['1.1.0', '1.0.0']);
    assert.equal(page.storage.get(STORAGE.source), good);
    page.menus.get('Show shared-core status')();
    assert.match(page.alerts.at(-1), /Active: 1\.0\.0/);
});

test('withdrawing an untried update leaves only the restored working core', () => {
    const good = core('1.0.0'), older = core('0.9.0');
    const page = runLoader({ storageValues: {
        [STORAGE.source]: good, [STORAGE.fallback]: older, [STORAGE.lastAttempt]: Date.now()
    } });
    manualUpdate(page, core('1.1.0'));
    manualUpdate(page, good);
    assert.equal(page.storage.get(STORAGE.source), good);
    assert.equal(page.storage.has(STORAGE.fallback), false);
});

test('concurrent cold installs both start without waiting for another page to reload', () => {
    const a = runLoader();
    const b = runLoader({ storage: a.storage });
    for (const page of [a, b]) {
        page.requests[0].onload({ status: 200, responseText: core('1.0.0') });
        assert.deepEqual([...(page.context.__coreRuns || [])], ['1.0.0']);
    }
    assert.equal(a.storage.has(STORAGE.fallback), false);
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

test('metadata outside the header and duplicate versions cannot replace a working core', () => {
    const source = core('1.0.0');
    const page = runLoader({ storageValues: { [STORAGE.source]: source, [STORAGE.lastAttempt]: Date.now() } });
    const next = core('1.1.0');
    for (const invalid of [next.replace('// @version', '// @version 2.0.0\n// @version'),
        next.replace('// @version', '// ==/UserScript==\n// @version'), 'not a header\n' + next]) {
        manualUpdate(page, invalid);
        assert.equal(page.storage.get(STORAGE.source), source);
        assert.equal(page.storage.has(STORAGE.fallback), false);
    }
});

test('a pending fallback is preserved if another tab stages an update during startup', () => {
    const newer = core('1.1.0');
    const current = core('1.0.0', 'GM_setValue("imdbRsLoader.sharedCore.source.v2", ' + JSON.stringify(newer) + ');');
    const page = runLoader({ storageValues: { [STORAGE.source]: current,
        [STORAGE.fallback]: core('0.9.0'), [STORAGE.lastAttempt]: Date.now() } });
    assert.equal(page.storage.get(STORAGE.source), newer);
    assert.ok(page.storage.has(STORAGE.fallback));
});
