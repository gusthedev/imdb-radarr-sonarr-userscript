const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const loaderSource = fs.readFileSync(path.join(__dirname, '..', 'imdb-radarr-sonarr-loader.user.js'), 'utf8');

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

function runLoader({ configured = true, storage = new Map(), denyRequest = false, hostname = 'www.google.com' } = {}) {
    if (!(storage instanceof Map)) storage = new Map(Object.entries(storage));
    const requests = [];
    const menus = new Map();
    const alerts = [];
    const timers = new Map();
    let syntaxChecks = 0;
    const context = {
        Function: function (source) { syntaxChecks++; return new Function(source); },
        URL,
        location: { hostname },
        console: { error() {}, info() {}, warn() {} },
        window: {
            alert: message => alerts.push(String(message)),
            setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
            clearTimeout(fn) { timers.delete(fn); }
        },
        GM_getValue: (key, fallback) => storage.has(key) ? storage.get(key) :
            (key === profileKey && configured ? profile : fallback),
        GM_setValue: (key, value) => storage.set(key, value),
        GM_deleteValue: key => storage.delete(key),
        GM_registerMenuCommand: (label, callback) => menus.set(label, callback),
        GM_xmlhttpRequest(request) {
            requests.push(request);
            if (denyRequest) throw new Error('denied');
        }
    };
    vm.runInNewContext(loaderSource, context, { filename: 'loader.user.js' });
    function answer(menu, ...answers) {
        context.window.prompt = () => answers.shift();
        menus.get(menu)();
    }
    return { alerts, context, menus, requests, storage, timers, answer, syntaxChecks: () => syntaxChecks };
}

function cachedPage(source, extra = {}) {
    return runLoader({ storage: { [STORAGE.source]: source, [STORAGE.lastAttempt]: Date.now(), ...extra } });
}

function download(request, responseText, etag = '') {
    request.onload({ status: 200, responseText, responseHeaders: etag && `ETag: "${etag}"\r\n` });
}

test('loader metadata allows IMDb title pages', () => {
    assert.doesNotMatch(loaderSource, /^\/\/\s*@exclude\s+\*:\/\/\*?\.?imdb\.com\//m);
});

test('loader leaves X and Twitter inactive even with an old cached core', () => {
    for (const hostname of ['x.com', 'www.x.com', 'twitter.com', 'mobile.twitter.com']) {
        const cached = core('5.6.6');
        const h = runLoader({ hostname, storage: { [STORAGE.source]: cached } });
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
    const published = fs.readFileSync(path.join(__dirname, '..', 'loader-version.txt'), 'utf8');
    assert.match(published, /^(?:0|[1-9]\d{0,14})(?:\.(?:0|[1-9]\d{0,14})){2}\r?\n?$/);
    assert.deepEqual([...loaderSource.matchAll(/^\/\/ @version +(.+)$/gm)].map(m => m[1]), [published.trim()]);
    assert.equal(loaderSource.match(/const LOADER_VERSION = '([^']+)'/)[1], fields.version);
    assert.deepEqual([...loaderSource.matchAll(/^\/\/ @connect +(.+)$/gm)].map(m => m[1]), ['api.github.com']);
});

test('a fresh browser waits for setup and persists both destinations across updates', () => {
    const first = runLoader({ configured: false });
    assert.equal(first.context.IMDB_RS_CONFIG, undefined);
    assert.equal(first.requests.length, 0);
    assert.equal(first.storage.size, 0);
    first.answer('Configure Radarr and Sonarr', 'https://movies.invalid/radarr/', 'http://localhost:8989', '.Private.invalid, ');
    assert.match(first.alerts.at(-1), /Addresses saved\. Reload/);
    const options = { configured: false, storage: first.storage };
    const next = runLoader(options);
    assert.equal(next.context.IMDB_RS_CONFIG.radarrBaseUrl, 'https://movies.invalid/radarr');
    assert.equal(next.context.IMDB_RS_CONFIG.sonarrBaseUrl, 'http://localhost:8989');
    assert.equal(next.requests.length, 1);
    assert.equal(runLoader({ ...options, hostname: 'tv.private.invalid' }).menus.size, 0);
    assert.equal(runLoader({ configured: false }).requests.length, 0);
});

const addressMenu = 'Configure Radarr and Sonarr';
const newAddresses = ['https://movies.invalid/app/', 'https://series.invalid/', '.Skip.invalid, OTHER.invalid'];

for (const initial of [null, profile]) {
    test(`a silently dropped address save leaves ${initial ? 'existing settings' : 'first setup'} unconfirmed until retry`, () => {
        const storage = new Map(initial ? [[profileKey, initial]] : []);
        const h = runLoader({ configured: false, storage });
        const save = h.context.GM_setValue;
        h.context.GM_setValue = () => {};
        h.answer(addressMenu, ...newAddresses);
        assert.match(h.alerts.at(-1), /could not verify/i);
        assert.doesNotMatch(h.alerts.at(-1), /Addresses saved|Reload|\.invalid/i);
        const stale = runLoader({ configured: false, storage: new Map(storage) }).context.IMDB_RS_CONFIG;
        assert.equal(stale?.radarrBaseUrl, initial?.radarrBaseUrl);
        assert.equal(stale?.sonarrBaseUrl, initial?.sonarrBaseUrl);
        h.context.GM_setValue = save;
        h.answer(addressMenu, ...newAddresses);
        assert.match(h.alerts.at(-1), /Addresses saved/);
        const fresh = runLoader({ configured: false, storage: new Map(storage) }).context.IMDB_RS_CONFIG;
        assert.equal(fresh.radarrBaseUrl, 'https://movies.invalid/app');
        assert.equal(fresh.sonarrBaseUrl, 'https://series.invalid');
        assert.deepEqual([...fresh.excludedDomains], ['skip.invalid', 'other.invalid']);
    });
}

for (const field of ['radarrBaseUrl', 'sonarrBaseUrl', 'excludedDomains']) {
    test(`a concurrent change to ${field} during an address save is detected and left intact`, () => {
        const h = runLoader({ storage: { [profileKey]: profile, 'imdbRs.library.tv.key': 'synthetic-secret' } });
        const writes = [];
        h.context.GM_setValue = (key, value) => {
            writes.push(key);
            h.storage.set(key, { ...value, [field]: profile[field] });
        };
        h.answer(addressMenu, ...newAddresses);
        assert.match(h.alerts.at(-1), /could not verify/i);
        assert.doesNotMatch(h.alerts.at(-1), /Addresses saved|\.invalid|synthetic-secret/i);
        assert.deepEqual(writes, [profileKey], 'no rollback over another tab or writes to library settings');
        assert.deepEqual(h.storage.get(profileKey)[field], profile[field]);
        assert.equal(h.storage.get('imdbRs.library.tv.key'), 'synthetic-secret');
    });
}

for (const failure of ['initial read', 'conflict check', 'write', 'readback']) {
    test(`address setup handles a failed ${failure} without leaking storage errors or claiming success`, () => {
        const h = runLoader({ configured: false });
        const get = h.context.GM_getValue;
        let reads = 0, writes = 0;
        h.context.GM_getValue = (key, fallback) => {
            if (key === profileKey && ['initial read', 'conflict check', 'readback'][reads++] === failure) {
                throw new Error('synthetic-secret');
            }
            return get(key, fallback);
        };
        h.context.GM_setValue = (key, value) => {
            writes++;
            if (failure === 'write') throw new Error('synthetic-secret');
            h.storage.set(key, value);
        };
        h.answer(addressMenu, ...newAddresses);
        assert.equal(h.alerts.length, 1);
        assert.match(h.alerts[0], /could not (read|verify)/i);
        assert.doesNotMatch(h.alerts[0], /Addresses saved|Reload|synthetic-secret|\.invalid/i);
        assert.equal(writes, ['initial read', 'conflict check'].includes(failure) ? 0 : 1);
        assert.equal(h.storage.has(profileKey), failure === 'readback', 'a committed write must not be undone');
    });
}

test('a storage error after committing the profile leaves the new defaults available on retry', () => {
    const h = runLoader({ configured: false });
    h.context.GM_setValue = (key, value) => {
        h.storage.set(key, value);
        throw new Error('synthetic-secret');
    };
    h.answer(addressMenu, ...newAddresses);
    assert.match(h.alerts.at(-1), /could not verify/i);
    assert.doesNotMatch(h.alerts.at(-1), /Addresses saved|Nothing saved|synthetic-secret/i);
    const defaults = [];
    h.context.window.prompt = (_message, value) => {
        defaults.push(value);
        return defaults.length === 3 ? null : value;
    };
    h.menus.get(addressMenu)();
    assert.deepEqual(defaults, ['https://movies.invalid/app', 'https://series.invalid', 'skip.invalid, other.invalid']);
    assert.equal(h.alerts.length, 1);
});

test('address verification accepts a round trip with reordered object properties', () => {
    const h = runLoader({ configured: false });
    h.context.GM_setValue = (key, value) => h.storage.set(key, Object.fromEntries(Object.entries(value).reverse()));
    h.answer(addressMenu, ...newAddresses);
    assert.match(h.alerts.at(-1), /Addresses saved/);
});

test('address setup is atomic and cannot redirect existing credentials', () => {
    const h = runLoader({ configured: false, storage: {
        'imdbRs.library.movie.url': profile.radarrBaseUrl, 'imdbRs.library.movie.key': 'old-secret',
        'imdbRs.library.tv.url': profile.sonarrBaseUrl
    } });
    const saved = h.storage.get(profileKey);
    assert.equal(saved.radarrBaseUrl, profile.radarrBaseUrl);
    assert.equal(saved.sonarrBaseUrl, profile.sonarrBaseUrl);
    assert.equal(JSON.stringify(saved).includes('old-secret'), false);
    const configure = (...answers) => h.answer('Configure Radarr and Sonarr', ...answers);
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
    const harness = runLoader();
    download(harness.requests[0], next, '540');
    assert.deepEqual([...harness.context.__coreRuns], ['5.4.0']);
    assert.equal(harness.storage.get(STORAGE.source), next);
    assert.equal(harness.storage.get(STORAGE.etag), '"540"');
});

test('fresh cache starts synchronously without a request', () => {
    const harness = cachedPage(core('5.3.5'));
    assert.deepEqual([...harness.context.__coreRuns], ['5.3.5']);
    assert.equal(harness.requests.length, 0);
});

test('missing core retries immediately despite a recent failed attempt', () => {
    const next = core('5.4.1');
    const harness = runLoader({ storage: { [STORAGE.lastAttempt]: Date.now() } });
    download(harness.requests[0], next, '541');
    assert.equal(harness.requests.length, 1);
    assert.deepEqual([...harness.context.__coreRuns], ['5.4.1']);
    assert.equal(harness.storage.get(STORAGE.source), next);
});

test('the legacy cache cannot delay a new download', () => {
    const next = core('5.5.0');
    const harness = runLoader({ storage: {
        'imdbRsLoader.sharedCore.source.v1': core('5.4.1'),
        'imdbRsLoader.sharedCore.lastAttempt.v1': Date.now()
    } });
    download(harness.requests[0], next, '550');
    assert.equal(harness.requests.length, 1);
    assert.deepEqual([...harness.context.__coreRuns], ['5.5.0']);
    assert.equal(harness.storage.get(STORAGE.source), next);
});

test('warm update is saved with rollback without double execution', () => {
    const current = core('5.3.5');
    const next = core('5.4.0');
    const harness = cachedPage(current, { [STORAGE.etag]: '"535"', [STORAGE.lastAttempt]: 0 });
    assert.equal(harness.requests[0].headers['If-None-Match'], '"535"');
    download(harness.requests[0], next, '540');
    assert.deepEqual([...harness.context.__coreRuns], ['5.3.5']);
    assert.equal(harness.storage.get(STORAGE.source), next);
    assert.equal(harness.storage.get(STORAGE.fallback), current);
});

test('runtime failure restores the rollback core', () => {
    const broken = core('5.4.0', "throw new Error('broken');");
    const fallback = core('5.3.5');
    const harness = cachedPage(broken, { [STORAGE.fallback]: fallback });
    assert.deepEqual([...harness.context.__coreRuns], ['5.4.0', '5.3.5']);
    assert.equal(harness.storage.get(STORAGE.source), fallback);
    assert.equal(harness.storage.has(STORAGE.fallback), false);
    assert.equal(harness.storage.has(STORAGE.rejected), true);
});

test('manual update bypasses caches and status reports all slots', () => {
    const harness = cachedPage(core('5.3.5'), { [STORAGE.etag]: '"535"' });
    const request = beginUpdate(harness);
    assert.match(request.url, /[?&]tm_refresh=\d+$/);
    assert.equal(request.headers['Cache-Control'], 'no-cache');
    request.onload({ status: 304, responseHeaders: '' });
    harness.menus.get('Show shared-core status')();
    assert.match(harness.alerts.at(-1), /Active: 5\.3\.5/);
    assert.match(harness.alerts.at(-1), /Cached: 5\.3\.5/);
});

test('ambiguous IMDb preference cycles and persists', () => {
    const harness = cachedPage(core('5.3.5'));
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
    const harness = cachedPage(current, { [STORAGE.lastAttempt]: 0 });
    harness.requests[0].onerror(new Error('offline'));
    assert.deepEqual([...harness.context.__coreRuns], ['5.3.5']);
    assert.equal(harness.storage.get(STORAGE.source), current);
});

test('a silent non-initializing core is rejected', () => {
    const broken = core('5.4.0', '', false);
    const harness = cachedPage(broken);
    assert.deepEqual([...harness.context.__coreRuns], ['5.4.0']);
    assert.equal(harness.storage.has(STORAGE.source), false);
});

test('a rejected update remains rejected after another page starts the restored core', () => {
    const broken = core('9.0.0', "throw new Error('broken');");
    const good = core('8.0.0');
    const first = cachedPage(broken, { [STORAGE.fallback]: good });
    const rejected = first.storage.get(STORAGE.rejected);
    assert.ok(rejected);
    first.storage.set(STORAGE.lastAttempt, 0);
    const second = runLoader({ storage: first.storage });
    download(second.requests[0], broken);
    assert.equal(second.storage.get(STORAGE.source), good);
    assert.equal(second.storage.get(STORAGE.rejected), rejected);
});

test('library requests are read-only, coalesced, sanitized, and cached across page loads', async () => {
    const { tab, read, cacheKey } = libraryTabs();
    const harness = tab();
    const first = read(harness);
    const second = read(harness);
    assert.equal(harness.requests.length, 1);
    assert.equal(first, second);
    const request = harness.requests[0];
    assert.equal(request.method, 'GET');
    assert.equal(request.url, 'https://radarr.example.com/api/v3/movie');
    assert.equal(request.headers['X-Api-Key'], 'old-key');
    request.onload({ status: 200, responseText: JSON.stringify([{ id: 7, tmdbId: 123, titleSlug: 'film', path: '/private', apiKey: 'secret', hasFile: true },
        { id: 8, imdbId: null, tvdbId: '456', titleSlug: null }]) });
    const result = await first;
    assert.equal(harness.timers.size, 0);
    assert.equal(result.rows[1].tvdbId, '456');
    assert.equal(result.rows[0].tmdbId, 123);
    assert.equal(result.rows[0].path, undefined);
    assert.equal(result.rows[0].apiKey, undefined);
    const next = tab();
    const cached = await read(next);
    assert.equal(cached.state, 'ready');
    assert.equal(cached.at, harness.storage.get(cacheKey).at);
    assert.equal(next.requests.length, 0);
});

test('login pages and invalid library rows never cache empty or partial results', async () => {
    const { tab, read, cacheKey } = libraryTabs('tv');
    for (const responseText of ['<html>Login required</html>', '{}', '[{"id":1},null]', '[{"id":0}]',
        '[{"id":1,"imdbId":{"path":"private"}}]', '[{"id":1,"tmdbId":[123]}]',
        '[{"id":1,"tvdbId":true}]', '[{"id":1},{"id":2,"titleSlug":{"path":"private"}}]']) {
        const page = tab();
        const pending = read(page);
        page.requests[0].onload({ status: 200, responseText });
        assert.equal((await pending).state, 'unavailable');
        assert.equal((await read(page)).state, 'unavailable');
        assert.equal(page.requests.length, 1);
        assert.equal(page.storage.has(cacheKey), false);
        assert.equal(page.timers.size, 0);
    }
});

test('a silent library request times out once and late callbacks cannot overwrite a retry', async () => {
    const { tab, read, reply, cacheKey } = libraryTabs();
    const page = tab();
    let now = Date.now(), aborts = 0;
    page.context.Date = { now: () => now };
    page.context.GM_xmlhttpRequest = request => {
        page.requests.push(request);
        return { abort() { aborts++; request.onabort(); } };
    };
    const pending = read(page);
    const [[expire, delay]] = page.timers;
    assert.equal(delay, 30_000);
    now += delay;
    expire();
    assert.equal((await pending).state, 'unavailable');
    assert.equal(aborts, 1);
    assert.equal(page.timers.size, 0);
    now += 59_999;
    page.requests[0].onerror();
    assert.equal((await read(page)).state, 'unavailable');
    now++;
    const retry = read(page);
    reply(page.requests[1], 2);
    assert.equal((await retry).rows[0].id, 2);
    reply(page.requests[0], 1);
    assert.equal(page.storage.get(cacheKey).rows[0].id, 2);
    assert.equal(page.timers.size, 0);
});

test('overlapping library reads across tabs preserve the later request regardless of reply order', async () => {
    for (const newerFirst of [true, false]) {
        const { tab, read, reply, storage, cacheKey } = libraryTabs();
        const first = tab(), second = tab(), third = tab();
        let now = Date.now();
        first.context.Date = second.context.Date = third.context.Date = { now: () => now };
        const old = read(first);
        now += 1000;
        const fresh = read(second);
        now += 1000;
        if (!newerFirst) reply(first.requests[0], 1);
        reply(second.requests[0], 2);
        const savedAt = now;
        now += 1000;
        if (newerFirst) reply(first.requests[0], 1);
        assert.equal((await old).rows[0].id, newerFirst ? 2 : 1);
        assert.equal((await fresh).rows[0].id, 2);
        assert.equal(storage.get(cacheKey).at, savedAt);
        assert.equal((await read(third)).rows[0].id, 2);
        assert.equal(third.requests.length, 0);
    }
});

function interceptCacheWrites(page, cacheKey, onWrite) {
    const save = page.context.GM_setValue;
    page.context.GM_setValue = (key, value) => key === cacheKey ? onWrite(value) : save(key, value);
    return () => { page.context.GM_setValue = save; };
}

test('cache access failures preserve valid empty results but never mask an invalid response after expiry', async () => {
    const { tab, read, reply, cacheKey } = libraryTabs('tv');
    const page = tab();
    let now = Date.now();
    page.context.Date = { now: () => now };
    const get = page.context.GM_getValue;
    page.context.GM_getValue = (key, fallback) => {
        if (key === cacheKey) throw new Error('cache unavailable');
        return get(key, fallback);
    };
    interceptCacheWrites(page, cacheKey, () => { throw new Error('cache unavailable'); });
    const first = read(page);
    page.requests[0].onload({ status: 200, responseText: '[]' });
    assert.equal((await first).state, 'ready');
    const empty = read(page);
    assert.equal(page.requests.length, 1);
    assert.equal((await empty).rows.length, 0);
    now += 300_000;
    const retry = read(page);
    page.requests[1].onload({ status: 200, responseText: '[{"id":1},null]' });
    assert.equal((await retry).state, 'unavailable');
    now += 59_999;
    assert.equal((await read(page)).state, 'unavailable');
    assert.equal(page.requests.length, 2);
    now++;
    const recovered = read(page);
    reply(page.requests[2], 3);
    assert.equal((await recovered).rows[0].id, 3);
});

test('a later shared lookup supersedes a local result, but an older late response cannot', async () => {
    const { tab, read, reply, cacheKey } = libraryTabs();
    const earlier = tab(), local = tab(), later = tab();
    let now = Date.now();
    earlier.context.Date = local.context.Date = later.context.Date = { now: () => now };
    interceptCacheWrites(local, cacheKey, () => {});
    const old = read(earlier);
    now++;
    const pending = read(local);
    now++;
    const fresh = read(later);
    reply(local.requests[0], 2);
    assert.equal((await pending).rows[0].id, 2);
    now++;
    reply(earlier.requests[0], 1);
    await old;
    assert.equal((await read(local)).rows[0].id, 2);
    now++;
    reply(later.requests[0], 3);
    await fresh;
    assert.equal((await read(local)).rows[0].id, 3);
    assert.equal(local.requests.length, 1);
});

test('manual refresh replaces pending loader reads and prevents stale cache writes', async () => {
    const { tab, read, reply, cacheKey } = libraryTabs();
    const h = tab();
    const old = read(h);
    h.menus.get('Refresh library status')();
    const fresh = read(h);
    assert.notEqual(fresh, old, 'manual refresh must not reuse the old promise');
    assert.equal(h.requests.length, 2);
    reply(h.requests[0], 1);
    await old;
    assert.equal(h.storage.has(cacheKey), false, 'old response must not repopulate the cache');
    assert.equal(read(h), fresh, 'old cleanup must not remove the fresh pending request');
    reply(h.requests[1], 2);
    await fresh;
    assert.equal(h.storage.get(cacheKey).rows[0].id, 2);
});

function libraryTabs(type = 'movie') {
    const prefix = 'imdbRs.library.' + type;
    const url = type === 'movie' ? profile.radarrBaseUrl : profile.sonarrBaseUrl;
    const other = cachedPage(core('8.0.0'), { [prefix + '.url']: url, [prefix + '.key']: 'old-key' });
    const { storage } = other;
    const tab = () => runLoader({ storage });
    const configure = (address, key = '') => {
        const answers = address ? [address, key] : [''];
        if (type === 'movie') answers.push('');
        else answers.unshift('');
        other.answer('Configure library status', ...answers);
    };
    const read = page => page.context.IMDB_RS_CONFIG.readLibrary(type);
    const reply = (request, id) => request.onload({ status: 200, responseText: JSON.stringify([{ id }]) });
    return { url, storage, tab, other, configure, read, reply, cacheKey: prefix + '.cache.v2' };
}

for (const type of ['movie', 'tv']) {
    for (const mode of ['throw', 'drop']) {
        test(`${type}: ${mode} during cache write keeps a validated result for five minutes and retries on expiry`, async () => {
            const { tab, read, reply, storage, cacheKey } = libraryTabs(type);
            const page = tab();
            let now = Date.now(), writes = 0;
            page.context.Date = { now: () => now };
            const restore = interceptCacheWrites(page, cacheKey, () => {
                writes++;
                if (mode === 'throw') throw new Error('private storage error');
            });
            const first = read(page);
            assert.equal(read(page), first, 'concurrent readers share one request');
            page.requests[0].onload({ status: 200, responseText: JSON.stringify([
                { id: 7, imdbId: 'tt1234567', path: '/private', apiKey: 'secret' }
            ]) });
            const result = await first;
            assert.equal(result.state, 'ready');
            assert.equal(result.rows[0].imdbId, 'tt1234567');
            assert.doesNotMatch(JSON.stringify(result), /private|secret|old-key|example\.com/);
            assert.equal(storage.has(cacheKey), false);
            assert.equal(page.timers.size, 0);
            assert.deepEqual(page.alerts, []);
            restore();
            now += 299_999;
            const cached = read(page);
            assert.equal(page.requests.length, 1, 'no second request before expiry');
            assert.equal((await cached).at, result.at);
            assert.equal((await read(page)).rows[0].id, 7);
            assert.equal(writes, 1);
            assert.equal(storage.has(cacheKey), false, 'reads do not retry persistence');
            now++;
            const retry = read(page);
            assert.equal(read(page), retry);
            assert.equal(page.requests.length, 2);
            reply(page.requests[1], 8);
            assert.equal((await retry).rows[0].id, 8);
            assert.equal(storage.get(cacheKey).rows[0].id, 8);
            const peer = tab();
            peer.context.Date = page.context.Date;
            assert.equal((await read(peer)).rows[0].id, 8);
            assert.equal(peer.requests.length, 0);
        });
    }

    test(`${type}: an unsaved result cannot survive key rotation, manual refresh or disabling the service`, async () => {
        const { tab, other, url, read, reply, configure, cacheKey } = libraryTabs(type);
        const page = tab();
        interceptCacheWrites(page, cacheKey, () => {});
        const original = read(page);
        reply(page.requests[0], 1);
        assert.equal((await original).state, 'ready');
        assert.equal((await read(page)).rows[0].id, 1);
        configure(url, 'replacement-key');
        const rotated = read(page);
        assert.equal(page.requests[1].headers['X-Api-Key'], 'replacement-key');
        reply(page.requests[1], 2);
        assert.equal((await rotated).rows[0].id, 2);
        other.menus.get('Refresh library status')();
        const refreshed = read(page);
        assert.equal(page.requests.length, 3);
        reply(page.requests[2], 3);
        assert.equal((await refreshed).rows[0].id, 3);
        configure('');
        assert.equal((await read(page)).state, 'unconfigured');
        assert.equal(page.requests.length, 3);
    });

    test(`${type}: a connection changed during a dropped cache write cannot publish the old result`, async () => {
        const { tab, url, read, reply, configure, cacheKey } = libraryTabs(type);
        const page = tab();
        const restore = interceptCacheWrites(page, cacheKey, () => configure(url, 'replacement-key'));
        const old = read(page);
        reply(page.requests[0], 1);
        assert.equal((await old).state, 'unavailable');
        restore();
        const next = read(page);
        assert.equal(page.requests[1].headers['X-Api-Key'], 'replacement-key');
        reply(page.requests[1], 2);
        assert.equal((await next).rows[0].id, 2);
    });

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
    download(beginUpdate(page), source, 'next');
}

test('manual checks keep the reload hint until the cached core is active', () => {
    const page = cachedPage(core('1.0.0'));
    const next = core('1.1.0');
    manualUpdate(runLoader({ storage: page.storage }), next);
    manualUpdate(page, next);
    assert.match(page.alerts.at(-1), /1\.1\.0.*Reload the page/);
    beginUpdate(page).onload({ status: 304 });
    assert.match(page.alerts.at(-1), /1\.1\.0.*Reload the page/);
    const refreshed = runLoader({ storage: page.storage });
    manualUpdate(refreshed, next);
    assert.match(refreshed.alerts.at(-1), /current \(1\.1\.0\)/);
});

test('a clock correction cannot indefinitely suppress core checks or undo request ordering', () => {
    const source = core('1.0.0');
    const future = Date.now() + 86_400_000;
    const page = cachedPage(source, { [STORAGE.lastAttempt]: future });
    assert.equal(page.requests.length, 1);
    assert.ok(page.storage.get(STORAGE.lastAttempt) <= Date.now());
    download(page.requests[0], source);
    assert.equal(runLoader({ storage: page.storage }).requests.length, 0);
    page.storage.set(STORAGE.lastAttempt, future);
    manualUpdate(page, source);
    assert.ok(page.storage.get(STORAGE.lastAttempt) <= Date.now());
    const near = Date.now() + 1_000;
    page.storage.set(STORAGE.lastAttempt, near);
    assert.equal(runLoader({ storage: page.storage }).requests.length, 0);
    manualUpdate(page, source);
    assert.ok(page.storage.get(STORAGE.lastAttempt) > near);
});

test('first good startup retires the fallback, old signatures and both legacy sources', () => {
    const current = core('1.1.0');
    const page = cachedPage(current, {
        [STORAGE.fallback]: core('1.0.0'),
        'imdbRsLoader.sharedCore.source.v1': core('0.9.0'),
        'imdbRsLoader.sharedCore.fallbackSource.v1': core('0.8.0'),
        'imdbRsLoader.sharedCore.startedSignature.v2': 'obsolete',
        [STORAGE.etag]: '"current"', [STORAGE.ambiguous]: 'radarr'
    });
    assert.deepEqual([...page.storage.values()].filter(x => String(x).startsWith('// ==UserScript==')), [current]);
    assert.equal(page.storage.has('imdbRsLoader.sharedCore.startedSignature.v2'), false);
    assert.equal(page.storage.get(STORAGE.etag), '"current"');
    assert.equal(page.storage.get(STORAGE.ambiguous), 'radarr');
    assert.equal(page.syntaxChecks(), 1);
    assert.equal(page.requests.length, 0);
});

test('a corrupt pending download restores the good copy before retiring it', () => {
    const good = core('1.0.0');
    const page = cachedPage('not a core', { [STORAGE.fallback]: good });
    assert.equal(page.storage.get(STORAGE.source), good);
    assert.equal(page.storage.has(STORAGE.fallback), false);
    assert.deepEqual([...page.context.__coreRuns], ['1.0.0']);
});

test('an unchanged response avoids reparsing and rewriting the active core', () => {
    const source = core('1.0.0');
    const page = cachedPage(source, { [STORAGE.lastAttempt]: 0 });
    const writes = [];
    const set = page.storage.set.bind(page.storage);
    page.storage.set = (key, value) => { writes.push(key); return set(key, value); };
    page.requests[0].onload({ status: 200, responseText: source, responseHeaders: 'Date: now\r\netag: "new"\r\nVary: Accept' });
    assert.equal(page.syntaxChecks(), 1);
    assert.ok(!writes.includes(STORAGE.source));
    assert.equal(page.storage.get(STORAGE.etag), '"new"');
});

for (const failure of ['abort', 'throw']) test('the updater can retry after ' + failure, () => {
    const good = core('1.0.0');
    const page = runLoader({ storage: { [STORAGE.source]: good }, denyRequest: failure === 'throw' });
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
    download(first.requests[0], core('1.0.0'));
    second.requests[0].ontimeout();
    assert.deepEqual([...second.context.__coreRuns], ['1.0.0']);
});

test('consecutive downloads before reload keep the running core for offline rollback', () => {
    const good = core('1.0.0');
    const pending = core('1.1.0', "throw new Error('never started');");
    const broken = core('1.2.0', "throw new Error('broken');");
    const page = cachedPage(good, { [STORAGE.lastAttempt]: 0 });
    download(page.requests[0], pending);
    manualUpdate(page, broken);
    assert.deepEqual([...page.context.__coreRuns], ['1.0.0']);
    assert.equal(page.storage.get(STORAGE.source), broken);
    page.menus.get('Show shared-core status')();
    assert.match(page.alerts.at(-1), /Rollback: 1\.0\.0/);

    const reload = runLoader({ storage: page.storage });
    assert.deepEqual([...reload.context.__coreRuns], ['1.2.0', '1.0.0']);
    assert.equal(reload.storage.get(STORAGE.source), good);
    assert.equal(reload.storage.has(STORAGE.fallback), false);
    assert.equal(reload.storage.has(STORAGE.etag), false);
    assert.ok(reload.storage.get(STORAGE.rejected));
    assert.equal(reload.requests.length, 0);
});

test('a successfully started update becomes the next rollback even after a repeated download', () => {
    const second = core('1.1.0');
    const first = cachedPage(core('1.0.0'));
    manualUpdate(first, second);
    const page = runLoader({ storage: first.storage });
    const broken = core('1.2.0', "throw new Error('broken');");
    manualUpdate(page, broken);
    manualUpdate(page, broken);
    assert.deepEqual([...page.context.__coreRuns], ['1.1.0']);
    assert.equal(page.storage.get(STORAGE.fallback), second);
    const reload = runLoader({ storage: page.storage });
    assert.deepEqual([...reload.context.__coreRuns], ['1.2.0', '1.1.0']);
    assert.equal(reload.storage.get(STORAGE.source), second);
});

test('another tab can confirm a pending update while an older tab is checking for the next one', () => {
    const page = cachedPage(core('1.0.0'));
    const { storage } = page;
    const second = core('1.1.0');
    manualUpdate(page, second);
    const next = beginUpdate(page);
    runLoader({ storage });
    download(next, core('1.1.0', 'throw Error("different bytes");'));
    manualUpdate(page, core('1.2.0', '', false));
    assert.equal(storage.get(STORAGE.fallback), second);
    const reload = runLoader({ storage });
    assert.deepEqual([...reload.context.__coreRuns], ['1.2.0', '1.1.0']);
    assert.equal(storage.get(STORAGE.source), second);
});

test('late replies cannot undo a newer download or restore a failed update after rollback', () => {
    const good = core('1.0.0');
    const a = cachedPage(good);
    const { storage } = a;
    const b = runLoader({ storage });
    const delayed = beginUpdate(a);
    const broken = core('1.1.0', 'throw Error("broken");');
    manualUpdate(b, broken);
    download(delayed, core('1.0.1'), 'late');
    assert.equal(storage.get(STORAGE.source), broken);
    assert.equal(storage.get(STORAGE.etag), '"next"');
    const pending = beginUpdate(b);
    runLoader({ storage });
    download(pending, core('1.2.0'));
    assert.equal(storage.get(STORAGE.source), good);
    assert.equal(storage.has(STORAGE.fallback), false);
    assert.equal(storage.has(STORAGE.etag), false);
    assert.ok(storage.get(STORAGE.rejected));
});

test('a core throwing after registering its instance cannot block the working rollback', () => {
    const good = core('1.0.0');
    const broken = core('1.1.0') + '\nthrow Error("startup failed");';
    const page = cachedPage(broken, { [STORAGE.fallback]: good });
    assert.deepEqual([...page.context.__coreRuns], ['1.1.0', '1.0.0']);
    assert.equal(page.storage.get(STORAGE.source), good);
    page.menus.get('Show shared-core status')();
    assert.match(page.alerts.at(-1), /Active: 1\.0\.0/);
});

test('withdrawing an untried update leaves only the restored working core', () => {
    const good = core('1.0.0'), older = core('0.9.0');
    const page = cachedPage(good, { [STORAGE.fallback]: older });
    manualUpdate(page, core('1.1.0'));
    manualUpdate(page, good);
    assert.equal(page.storage.get(STORAGE.source), good);
    assert.equal(page.storage.has(STORAGE.fallback), false);
});

test('concurrent cold installs both start without waiting for another page to reload', () => {
    const a = runLoader();
    const b = runLoader({ storage: a.storage });
    for (const page of [a, b]) {
        download(page.requests[0], core('1.0.0'));
        assert.deepEqual([...(page.context.__coreRuns || [])], ['1.0.0']);
    }
    assert.equal(a.storage.has(STORAGE.fallback), false);
});

test('warm startup validates cached source only once', () => {
    const h = cachedPage(core('9.0.0'), { [STORAGE.fallback]: core('8.9.0') });
    assert.equal(h.syntaxChecks(), 1);
    assert.equal(h.requests.length, 0);
});

test('excluded sites skip all loader work and preserve the good cached core', () => {
    const source = core('5.6.13');
    const h = runLoader({ hostname: 'www.example.com.', storage: { [STORAGE.source]: source } });
    assert.equal(h.syntaxChecks(), 0);
    assert.equal(h.requests.length, 0);
    assert.equal(h.menus.size, 0);
    assert.equal(h.storage.get(STORAGE.source), source);
});

test('type memory only accepts IMDb title IDs confirmed on IMDb and expires after 90 days', () => {
    const key = 'imdbRs.titleTypes.v1';
    const storage = { [STORAGE.source]: core('5.7.0'), [STORAGE.lastAttempt]: Date.now(),
        [key]: { tt8: { type: 'tv', at: Date.now() - 90 * 86400000 } } };
    const h = runLoader({ hostname: 'www.imdb.com', storage });
    const config = h.context.IMDB_RS_CONFIG;
    assert.equal(config.getTitleType('tt8'), undefined);
    config.rememberTitleType('Title', 'movie');
    config.rememberTitleType('tt6', 'unknown');
    config.rememberTitleType('tt7', 'movie');
    assert.deepEqual(Object.keys(h.storage.get(key)), ['tt7']);
    assert.deepEqual(Object.keys(h.storage.get(key).tt7).sort(), ['at', 'type']);
    const search = runLoader({ hostname: 'notimdb.com', storage: h.storage });
    search.context.IMDB_RS_CONFIG.rememberTitleType('tt7', 'tv');
    assert.equal(search.context.IMDB_RS_CONFIG.getTitleType('tt7'), 'movie');
    assert.equal(search.requests.length, 0);
});

test('type memory evicts the oldest ID when full', () => {
    const key = 'imdbRs.titleTypes.v1';
    const rows = Array.from({ length: 500 }, (_, i) => ['tt' + i, { type: 'movie', at: Date.now() }]);
    const h = runLoader({ hostname: 'imdb.com', storage: { [key]: Object.fromEntries(rows) } });
    const config = h.context.IMDB_RS_CONFIG;
    config.rememberTitleType('tt501', 'tv');
    assert.equal(config.getTitleType('tt0'), undefined);
    assert.equal(config.getTitleType('tt501'), 'tv');
    assert.equal(Object.keys(h.storage.get(key)).length, 500);
});

test('iOS: both library connections survive a fresh tab when batch writes silently do nothing', async () => {
    const h = cachedPage(core('5.8.13'));
    h.context.GM_setValues = () => {};
    h.answer('Configure library status', profile.radarrBaseUrl, 'movie-key', profile.sonarrBaseUrl, 'tv-key');
    assert.match(h.alerts.at(-1), /settings saved/);
    const fresh = runLoader({ storage: new Map(h.storage) });
    for (const [type, base, endpoint] of [['movie', profile.radarrBaseUrl, 'movie'], ['tv', profile.sonarrBaseUrl, 'series']]) {
        const result = fresh.context.IMDB_RS_CONFIG.readLibrary(type);
        const request = fresh.requests.at(-1);
        assert.equal(request?.url, base + '/api/v3/' + endpoint);
        assert.equal(request.headers['X-Api-Key'], type + '-key');
        request.onload({ status: 200, responseText: '[]' });
        assert.equal((await result).state, 'ready');
    }
});

test('refresh works without a functional batch API and never rewrites credentials', () => {
    const { other: h, storage } = libraryTabs();
    h.context.GM_setValues = () => { throw new Error('unsupported'); };
    const writes = [];
    h.context.GM_setValue = (key, value) => { writes.push(key); storage.set(key, value); };
    h.menus.get('Refresh library status')();
    assert.deepEqual(writes, ['imdbRs.library.movie.revision', 'imdbRs.library.tv.revision']);
    assert.equal(storage.get('imdbRs.library.movie.key'), 'old-key');
});

for (const failure of ['clear', 'url', 'key', 'revision']) {
    test('failed library ' + failure + ' write keeps the old connections and reports no secrets', () => {
        const { other: h, storage, url } = libraryTabs();
        const replacement = 'https://replacement.example.com';
        const prefix = 'imdbRs.library.tv.';
        storage.set(prefix + 'url', profile.sonarrBaseUrl);
        storage.set(prefix + 'key', 'previous-key');
        storage.set(prefix + 'cache.v2', { rows: [] });
        const before = new Map(storage);
        const mismatches = [];
        h.context.GM_setValue = (key, value) => {
            if (failure === 'clear' && key === prefix + 'key' && !value) return;
            if (failure === 'url' && key === prefix + 'url') return;
            if (failure === 'key' && value === 'replacement-key') throw new Error(value);
            if (failure === 'revision' && key === prefix + 'revision') return;
            storage.set(key, value);
            const host = storage.get(prefix + 'url');
            const secret = storage.get(prefix + 'key');
            if (secret && host !== (secret === 'previous-key' ? profile.sonarrBaseUrl : replacement)) mismatches.push(key);
        };
        h.answer('Configure library status', url, 'rotated-key', replacement, 'replacement-key');
        assert.match(h.alerts.at(-1), /could not .*sav/i);
        assert.doesNotMatch(h.alerts.at(-1), /example|previous-key|replacement-key|rotated-key|settings saved/i);
        assert.deepEqual(mismatches, []);
        assert.deepEqual(storage, before);
    });
}

test('a concurrent host change cannot inherit a key during save or recovery', () => {
    const { other: h, storage, configure } = libraryTabs();
    const prefix = 'imdbRs.library.movie.';
    h.context.GM_setValue = (key, value) => {
        storage.set(key, value);
        if (key === prefix + 'key' && !value) storage.set(prefix + 'url', 'https://another.example.com');
    };
    configure('https://new.example.com', 'new-key');
    assert.match(h.alerts.at(-1), /could not .*sav/i);
    assert.equal(storage.get(prefix + 'url'), 'https://another.example.com');
    assert.equal(storage.get(prefix + 'key'), '');
});

test('configuring two services is atomic and never reuses a key at a new address', () => {
    const url = profile.radarrBaseUrl;
    const urlKey = 'imdbRs.library.movie.url', secretKey = 'imdbRs.library.movie.key';
    const h = cachedPage(core('5.7.0'), { [urlKey]: url, [secretKey]: 'first' });
    const configure = (...inputs) => h.answer('Configure library status', ...inputs);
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
    const h = cachedPage(core('5.6.13'), { [STORAGE.etag]: 'before' });
    h.context.IMDB_RS_CONFIG.checkForUpdate();
    download(h.requests[0], core('5.7.0'));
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
    const page = cachedPage(source);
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
    const page = cachedPage(current, { [STORAGE.fallback]: core('0.9.0') });
    assert.equal(page.storage.get(STORAGE.source), newer);
    assert.ok(page.storage.has(STORAGE.fallback));
});
