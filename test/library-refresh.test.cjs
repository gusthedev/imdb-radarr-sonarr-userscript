const { source: core, page, destination } = require('../test-support/dom.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const loader = fs.readFileSync(path.join(__dirname, '..', 'imdb-radarr-sonarr-loader.user.js'), 'utf8');
const services = { movie: 'Radarr', tv: 'Sonarr' };
const types = Object.keys(services);
const cacheKey = type => `imdbRs.library.${type}.cache.v2`;
const legacyKey = type => `imdbRs.library.${type}.cache.v1`;
const cacheKeys = types.flatMap(type => [cacheKey(type), legacyKey(type)]);
const rows = (type, id) => [{ id, tmdbId: type === 'movie' ? 77 : 88, titleSlug: `${type}-${id}` }];

// Exercise the real menu, loader, core, and DOM with an explicit response order
// and clock. No API server, private credentials, or wall-clock sleeps are needed.
function setup(t, displayed = types, sharedStorage) {
    const html = displayed.map(type => `<article id="${type}"><a href="https://www.themoviedb.org/${type}/${type === 'movie' ? 77 : 88}">${type}</a></article>`).join('');
    const { w, settle } = page(t, html, 'https://catalog.example.org/');
    let now = 1_800_000_000_000;
    const requests = [], alerts = [], menus = new Map();
    const storage = sharedStorage || new Map([
        ['imdbRsLoader.sharedCore.source.v2', core],
        ['imdbRsLoader.sharedCore.lastAttempt.v2', now]
    ]);
    if (!sharedStorage) {
        for (const [type, service] of Object.entries(services)) {
            storage.set(`imdbRs.library.${type}.url`, `https://${service.toLowerCase()}.example.com`);
            storage.set(`imdbRs.library.${type}.key`, 'local-test-key');
        }
    }
    w.Date.now = () => now;
    w.GM_getValue = (key, fallback) => storage.has(key) ? storage.get(key) : fallback;
    w.GM_setValue = (key, value) => storage.set(key, value);
    const listeners = new Map();
    w.GM_addValueChangeListener = (key, callback) => listeners.set(key, callback);
    w.GM_deleteValue = key => storage.delete(key);
    w.GM_registerMenuCommand = (name, callback) => menus.set(name, callback);
    w.GM_xmlhttpRequest = request => requests.push(request);
    w.alert = message => alerts.push(message);
    w.eval(loader);
    return {
        w, requests, alerts, storage, settle,
        button: type => w.document.querySelector(`#${type} button`),
        pending: type => requests.filter(request => request.url.endsWith(type === 'tv' ? '/series' : '/movie')),
        signal(type, hidden) {
            Object.defineProperty(w.document, 'hidden', { value: hidden, configurable: true });
            const key = `imdbRs.library.${type}.revision`;
            listeners.get(key)(key, '', storage.get(key), true);
        },
        configure(...answers) {
            w.prompt = () => answers.shift();
            menus.get('Configure library status')();
        },
        refresh: () => menus.get('Refresh library status')(),
        focus: () => w.dispatchEvent(new w.Event('focus')),
        advance: ms => { now += ms; }
    };
}

function respond(request, data) {
    request.onload({ status: 200, responseText: JSON.stringify(data) });
}

async function matchingPage(t, displayed = types) {
    const h = setup(t, displayed);
    await h.settle();
    for (const type of displayed) respond(h.pending(type)[0], rows(type, 1));
    await h.settle();
    return h;
}

function failDeletes(h, failures) {
    const attempted = [];
    h.w.GM_deleteValue = key => {
        attempted.push(key);
        if (failures.includes(key)) throw new Error('synthetic private storage error');
        h.storage.delete(key);
    };
    return attempted;
}

for (const [type, service] of Object.entries(services)) {
    test(`${service}: a retained cache cannot interrupt a same-address key change or restore stale matches`, async t => {
        const h = await matchingPage(t, [type]);
        const peer = setup(t, [type], h.storage);
        await peer.settle();
        assert.equal(peer.button(type).textContent, `✓ In ${service}`);
        const old = h.storage.get(cacheKey(type));
        h.storage.set(legacyKey(type), old);
        const attempted = failDeletes(h, [cacheKey(type)]);
        const answers = types.flatMap(name => [h.storage.get(`imdbRs.library.${name}.url`), name === type ? 'rotated-key' : '']);
        h.configure(...answers);
        assert.deepEqual(h.alerts, ['[IMDb to Radarr/Sonarr loader] Library-status settings saved.']);
        assert.deepEqual(attempted, [cacheKey(type), legacyKey(type)]);
        assert.equal(h.storage.has(legacyKey(type)), false);
        assert.equal(h.storage.get(cacheKey(type)), old);
        const revision = h.storage.get(`imdbRs.library.${type}.revision`);
        assert.ok(revision && revision !== old.revision);
        assert.equal(h.button(type).textContent, service, 'the saving tab drops its checkmark immediately');
        peer.signal(type, true);
        await h.settle();
        assert.equal(peer.requests.length, 0, 'hidden tab stays idle');
        assert.equal(h.requests.length, 2);
        const fresh = h.pending(type)[1];
        assert.equal(fresh.headers['X-Api-Key'], 'rotated-key');
        assert.ok(fresh.url.startsWith(old.baseUrl + '/api/v3/'));
        respond(fresh, []);
        await h.settle();
        peer.focus();
        await peer.settle();
        assert.equal(peer.requests.length, 0, 'restored tab uses the replacement snapshot');
        for (const tab of [h, peer]) assert.match(tab.button(type).title, /Not in library/);
        const updated = h.storage.get(cacheKey(type));
        assert.equal(updated.revision, revision);
        assert.doesNotMatch(JSON.stringify(updated), /rotated-key|local-test-key/);
    });

    test(`${service}: a visible tab picks up a disabled service without another API call`, async t => {
        const page = setup(t, [type]);
        await page.settle();
        respond(page.pending(type)[0], rows(type, 1));
        await page.settle();
        const editor = setup(t, [type], page.storage);
        await editor.settle();
        assert.equal(editor.requests.length, 0);
        assert.equal(editor.button(type).textContent, `✓ In ${service}`);
        editor.configure('', '');
        await editor.settle();
        assert.match(editor.button(type).title, /not configured/);
        page.signal(type, false);
        await page.settle();
        assert.match(page.button(type).title, /not configured/);
        assert.equal(page.pending(type).length, 1);
        assert.match(destination(page.button(type)), /\/add\/new\?/);
    });

    test(`${service}: a restored tab discards its pending result and uses the other tab's refreshed cache`, async t => {
        const page = setup(t, [type]);
        await page.settle();
        const other = setup(t, [type], page.storage);
        other.refresh();
        await other.settle();
        assert.equal(other.pending(type).length, 1);
        page.signal(type, true);
        await page.settle();
        assert.equal(page.pending(type).length, 1, 'remote changes do not wake a hidden tab');
        respond(other.pending(type)[0], rows(type, 2));
        await other.settle();
        page.w.dispatchEvent(new page.w.Event('pageshow'));
        await page.settle();
        respond(page.pending(type)[0], rows(type, 1));
        page.focus();
        await page.settle();
        assert.equal(page.pending(type).length, 1, 'the shared cache suffices');
        assert.equal(page.storage.get(cacheKey(type)).rows[0].id, 2);
        assert.ok(destination(page.button(type)).endsWith('/' + type + '-2'));
    });

    for (const oldFirst of [true, false]) {
        test(`${service}: refresh ignores an old response arriving ${oldFirst ? 'before' : 'after'} the fresh response`, async t => {
            const h = setup(t, [type]);
            await h.settle();
            const old = h.pending(type)[0];
            h.refresh();
            await h.settle();
            assert.equal(h.pending(type).length, 2);
            const fresh = h.pending(type)[1];
            if (oldFirst) {
                respond(old, rows(type, 1));
                await h.settle();
                assert.equal(h.storage.has(cacheKey(type)), false);
                assert.equal(h.button(type).textContent, service);
                assert.doesNotMatch(h.button(type).title, /Not in library|Already in/);
                h.focus();
                await h.settle();
                assert.equal(h.pending(type).length, 2, 'old cleanup must not detach the fresh request');
            }
            respond(fresh, rows(type, 2));
            await h.settle();
            if (!oldFirst) {
                respond(old, rows(type, 1));
                await h.settle();
            }
            assert.equal(h.storage.get(cacheKey(type)).rows[0].id, 2);
            assert.equal(h.button(type).textContent, `✓ In ${service}`);
            assert.equal(destination(h.button(type)), `https://${service.toLowerCase()}.example.com/${type === 'tv' ? 'series' : 'movie'}/${type}-2`);
            h.advance(5 * 60_000 - 1);
            h.focus();
            await h.settle();
            assert.equal(h.pending(type).length, 2, 'successful results retain the five-minute cache');
            h.advance(1);
            h.focus();
            await h.settle();
            assert.equal(h.pending(type).length, 3, 'automatic refresh resumes when the cache expires');
        });
    }

    test(`${service}: consecutive refreshes keep only the latest generation and coalesce normal reads`, async t => {
        const h = setup(t, [type]);
        // The initial read is queued but has not reached the loader yet.
        h.refresh();
        h.refresh();
        await h.settle();
        assert.equal(h.pending(type).length, 1, 'superseded queued reads must not start API calls');
        h.refresh();
        await h.settle();
        h.refresh();
        await h.settle();
        assert.equal(h.pending(type).length, 3);
        respond(h.pending(type)[1], rows(type, 2));
        h.pending(type)[0].ontimeout();
        await h.settle();
        assert.equal(h.storage.has(cacheKey(type)), false);
        h.focus();
        const read = h.w.IMDB_RS_CONFIG.readLibrary(type);
        assert.equal(h.w.IMDB_RS_CONFIG.readLibrary(type), read);
        await h.settle();
        assert.equal(h.pending(type).length, 3);
        respond(h.pending(type)[2], rows(type, 3));
        await read;
        await h.settle();
        assert.equal(h.storage.get(cacheKey(type)).rows[0].id, 3);
        assert.equal(h.button(type).textContent, `✓ In ${service}`);
    });

    test(`${service}: a failed refresh stays unknown, backs off for one minute, and recovers`, async t => {
        const h = setup(t, [type]);
        await h.settle();
        h.refresh();
        await h.settle();
        h.pending(type)[1].onerror();
        await h.settle();
        respond(h.pending(type)[0], rows(type, 1));
        await h.settle();
        assert.equal(h.storage.has(cacheKey(type)), false, 'stale success cannot undo a current failure');
        assert.equal(h.button(type).textContent, service);
        assert.match(h.button(type).title, /Library status unavailable/);
        assert.doesNotMatch(h.button(type).title, /Not in library/);
        h.advance(59_999);
        h.focus();
        assert.equal((await h.w.IMDB_RS_CONFIG.readLibrary(type)).state, 'unavailable');
        await h.settle();
        assert.equal(h.pending(type).length, 2, 'stale success must not clear the loader failure backoff');
        h.advance(1);
        h.focus();
        await h.settle();
        assert.equal(h.pending(type).length, 3);
        respond(h.pending(type)[2], rows(type, 3));
        await h.settle();
        assert.equal(h.button(type).textContent, `✓ In ${service}`);
        assert.equal(h.storage.get(cacheKey(type)).rows[0].id, 3);
    });

    test(`${service}: late failures cannot extend backoff and manual refresh can retry immediately`, async t => {
        const h = setup(t, [type]);
        await h.settle();
        h.refresh();
        await h.settle();
        h.pending(type)[1].ontimeout();
        await h.settle();
        h.advance(30_000);
        h.pending(type)[0].onabort();
        await h.settle();
        h.advance(30_000);
        h.focus();
        await h.settle();
        assert.equal(h.pending(type).length, 3, 'a stale failure cannot restart the current backoff');
        h.pending(type)[2].onload({ status: 503, responseText: 'temporarily unavailable' });
        await h.settle();
        h.refresh();
        await h.settle();
        assert.equal(h.pending(type).length, 4, 'explicit refresh bypasses both failure backoffs');
        respond(h.pending(type)[3], rows(type, 4));
        await h.settle();
        assert.equal(h.button(type).textContent, `✓ In ${service}`);
        assert.equal(h.storage.get(cacheKey(type)).rows[0].id, 4);
    });
}

test('a backward clock change expires both library snapshots and failure backoff', async t => {
    const h = setup(t, ['movie']);
    await h.settle();
    respond(h.pending('movie')[0], rows('movie', 1));
    await h.settle();
    h.advance(-60_000);
    h.focus();
    await h.settle();
    assert.equal(h.pending('movie').length, 2);
    h.pending('movie')[1].onerror();
    await h.settle();
    h.advance(-60_000);
    h.focus();
    await h.settle();
    assert.equal(h.pending('movie').length, 3);
    respond(h.pending('movie')[2], []);
    await h.settle();
    assert.match(h.button('movie').title, /Not in library/);
});

test('both libraries recover from undeletable stale entries and failed replacement writes', async t => {
    const h = await matchingPage(t);
    const attempted = failDeletes(h, cacheKeys);
    const save = h.w.GM_setValue;
    h.w.GM_setValue = (key, value) => {
        if (key === cacheKey('movie')) throw new Error('synthetic cache failure');
        if (key !== cacheKey('tv')) save(key, value);
    };
    h.refresh();
    await h.settle();
    assert.deepEqual(attempted, cacheKeys);
    for (const type of types) respond(h.pending(type)[1], rows(type, 2));
    await h.settle();
    for (const type of types) {
        assert.equal(h.storage.get(cacheKey(type)).rows[0].id, 1, 'old revision remains in storage');
        assert.equal(h.button(type).textContent, '✓ In ' + services[type]);
        assert.ok(destination(h.button(type)).endsWith('/' + type + '-2'));
    }
    // A server switch redraws both controls. The unchanged library can reuse its local result.
    const replacement = 'https://replacement.invalid/app';
    h.configure(replacement, 'new-key', h.storage.get('imdbRs.library.tv.url'), '');
    await h.settle();
    assert.equal(h.pending('tv').length, 2);
    assert.ok(destination(h.button('tv')).endsWith('/tv-2'));
    assert.equal(h.button('movie').textContent, 'Radarr');
    const request = h.pending('movie')[2];
    assert.equal(request.url, replacement + '/api/v3/movie');
    assert.equal(request.headers['X-Api-Key'], 'new-key');
    respond(request, []);
    await h.settle();
    assert.match(h.button('movie').title, /Not in library/);
    h.w.GM_setValue = save;
    h.refresh();
    await h.settle();
    for (const type of types) respond(h.pending(type).at(-1), rows(type, 3));
    await h.settle();
    const peer = setup(t, types, h.storage);
    await peer.settle();
    assert.equal(peer.requests.length, 0);
    for (const type of types) assert.ok(destination(peer.button(type)).endsWith('/' + type + '-3'));
});

test('manual refresh keeps going after independent legacy and current cache deletion failures', async t => {
    const h = await matchingPage(t);
    for (const type of types) h.storage.set(legacyKey(type), h.storage.get(cacheKey(type)));
    const failures = [legacyKey('movie'), cacheKey('tv')];
    const attempted = failDeletes(h, failures);
    h.refresh();
    assert.deepEqual(attempted, cacheKeys);
    assert.deepEqual(cacheKeys.filter(key => h.storage.has(key)), failures);
    assert.deepEqual(h.alerts, [], 'manual refresh remains silent');
    await h.settle();
    assert.equal(h.requests.length, 4);
    for (const type of types) {
        const fresh = h.pending(type)[1];
        assert.equal(fresh.headers['X-Api-Key'], 'local-test-key');
        assert.equal(h.button(type).textContent, services[type]);
        respond(fresh, rows(type, 2));
    }
    await h.settle();
    for (const type of types) {
        assert.ok(destination(h.button(type)).endsWith('/' + type + '-2'));
        assert.equal(h.storage.get(cacheKey(type)).revision, h.storage.get(`imdbRs.library.${type}.revision`));
    }
});

test('a visible peer rejects undeletable snapshots before the refreshing tab has new results', async t => {
    const h = await matchingPage(t);
    const peer = setup(t, types, h.storage);
    await peer.settle();
    assert.equal(peer.requests.length, 0);
    const attempted = failDeletes(h, cacheKeys);
    h.refresh();
    assert.deepEqual(attempted, cacheKeys);
    await h.settle();
    peer.advance(1);
    for (const type of types) peer.signal(type, false);
    await peer.settle();
    assert.equal(peer.requests.length, 2);
    for (const type of types) {
        assert.equal(peer.button(type).textContent, services[type]);
        respond(peer.pending(type)[0], []);
    }
    await peer.settle();
    h.advance(2); // The original request finishes after the peer wrote its result.
    for (const type of types) respond(h.pending(type)[1], rows(type, 1));
    await h.settle();
    for (const type of types) {
        assert.match(peer.button(type).title, /Not in library/);
        assert.match(h.button(type).title, /Not in library/, 'the later lookup wins in both tabs');
    }
});

test('one menu refresh updates both services and clears successful cached status', async t => {
    const h = setup(t);
    await h.settle();
    for (const type of types) respond(h.pending(type)[0], rows(type, 1));
    await h.settle();
    h.refresh();
    for (const [type, service] of Object.entries(services)) {
        assert.equal(h.storage.has(cacheKey(type)), false);
        assert.equal(h.button(type).textContent, service);
    }
    await h.settle();
    assert.equal(h.requests.length, 4, 'exactly one new request per displayed service');
    for (const type of types) respond(h.pending(type)[1], []);
    await h.settle();
    for (const type of types) assert.match(h.button(type).title, /Not in library/);
});

for (const type of types) {
    test(`${services[type]}: switching API servers with another tab in flight uses only the replacement credentials`, async t => {
        const page = setup(t);
        await page.settle();
        const other = type === 'tv' ? 'movie' : 'tv';
        const old = page.pending(type)[0];
        respond(page.pending(other)[0], rows(other, 1));
        await page.settle();
        const editor = setup(t, [], page.storage);
        await editor.settle();
        const replacement = 'https://replacement.invalid/app';
        const answers = types.flatMap(service => service === type
            ? [replacement, 'replacement-key']
            : [page.storage.get(`imdbRs.library.${service}.url`), '']);
        editor.configure(...answers);
        // This tab missed the remote notification while suspended.
        page.focus();
        await page.settle();
        assert.equal(page.pending(type).length, 2);
        const fresh = page.pending(type)[1];
        assert.equal(fresh.url, replacement + '/api/v3/' + (type === 'tv' ? 'series' : 'movie'));
        assert.equal(fresh.headers['X-Api-Key'], 'replacement-key');
        assert.equal(page.pending(other).length, 1, 'unaffected service uses its cache');
        assert.equal(page.button(other).textContent, '✓ In ' + services[other]);
        respond(fresh, []);
        respond(old, rows(type, 1));
        await page.settle();
        assert.match(page.button(type).title, /Not in library/);
        assert.equal(page.storage.get(cacheKey(type)).rows.length, 0);
        page.signal(type, false);
        await page.settle();
        assert.equal(page.pending(type).length, 2, 'late notification does not trigger another request');
    });
}

test('both services: changing keys, disabling and re-enabling refreshes checkmarks in the original tab', async t => {
    const page = setup(t);
    const editor = setup(t, [], page.storage);
    await page.settle();
    const urls = types.map(type => page.storage.get(`imdbRs.library.${type}.url`));
    for (const type of types) respond(page.pending(type)[0], rows(type, 1));
    await page.settle();
    editor.configure(urls[0], 'updated-movie', urls[1], 'updated-tv');
    for (const type of types) page.signal(type, false);
    await page.settle();
    for (const type of types) {
        assert.equal(page.pending(type).length, 2);
        assert.equal(page.pending(type)[1].headers['X-Api-Key'], 'updated-' + type);
        assert.doesNotMatch(page.button(type).title, /Already in/);
    }
    editor.configure('', '');
    for (const type of types) page.signal(type, false);
    await page.settle();
    for (const type of types) {
        respond(page.pending(type)[1], rows(type, 2));
        assert.match(page.button(type).title, /not configured/);
        assert.equal(page.pending(type).length, 2);
    }
    await page.settle();
    editor.configure(urls[0], 'new-movie', urls[1], 'new-tv');
    for (const type of types) page.signal(type, true);
    await page.settle();
    assert.equal(page.requests.length, 4, 'hidden tab stays idle');
    Object.defineProperty(page.w.document, 'hidden', { value: false });
    page.w.document.dispatchEvent(new page.w.Event('visibilitychange'));
    await page.settle();
    for (const type of types) {
        assert.equal(page.pending(type).length, 3);
        const fresh = page.pending(type)[2];
        assert.equal(fresh.headers['X-Api-Key'], 'new-' + type);
        respond(fresh, rows(type, 3));
    }
    await page.settle();
    for (const type of types) {
        assert.equal(page.button(type).textContent, '✓ In ' + services[type]);
        assert.equal(page.storage.get(cacheKey(type)).rows[0].id, 3);
    }
});
