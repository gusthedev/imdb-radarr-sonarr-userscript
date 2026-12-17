const { JSDOM } = require('jsdom');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const core = fs.readFileSync(path.join(__dirname, '..', 'imdb-radarr-sonarr.user.js'), 'utf8');
const loader = fs.readFileSync(path.join(__dirname, '..', 'imdb-radarr-sonarr-loader.user.js'), 'utf8');
const services = { movie: 'Radarr', tv: 'Sonarr' };
const cacheKey = type => `imdbRs.library.${type}.cache.v2`;
const rows = (type, id) => [{ id, tmdbId: type === 'movie' ? 77 : 88, titleSlug: `${type}-${id}` }];

// Exercise the real menu, loader, core, and DOM with an explicit response order
// and clock. No API server, private credentials, or wall-clock sleeps are needed.
function setup(t, types = ['movie', 'tv'], sharedStorage) {
    const html = types.map(type => `<article id="${type}"><a href="https://www.themoviedb.org/${type}/${type === 'movie' ? 77 : 88}">${type}</a></article>`).join('');
    const dom = new JSDOM(html, { url: 'https://catalog.example.org/', runScripts: 'outside-only' });
    const w = dom.window;
    t.after(() => { w[Symbol.for('shared.imdb.radarr.sonarr.instance')]?.observer?.disconnect(); w.close(); });
    let now = 1_800_000_000_000;
    const frames = [], requests = [], opened = [], menus = new Map();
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
    w.setTimeout = () => 0;
    w.requestAnimationFrame = fn => { frames.push(fn); return frames.length; };
    w.open = url => opened.push(url);
    w.GM_getValue = (key, fallback) => storage.has(key) ? storage.get(key) : fallback;
    w.GM_setValue = (key, value) => storage.set(key, value);
    w.GM_setValues = values => {
        for (const [key, value] of Object.entries(values)) storage.set(key, value);
    };
    const listeners = new Map();
    w.GM_addValueChangeListener = (key, callback) => listeners.set(key, callback);
    w.GM_deleteValue = key => storage.delete(key);
    w.GM_registerMenuCommand = (name, callback) => menus.set(name, callback);
    w.GM_xmlhttpRequest = request => requests.push(request);
    w.eval(loader);
    return {
        w, requests, storage, opened,
        button: type => w.document.querySelector(`#${type} button`),
        pending: type => requests.filter(request => request.url.endsWith(type === 'tv' ? '/series' : '/movie')),
        signal(type, hidden) {
            Object.defineProperty(w.document, 'hidden', { value: hidden, configurable: true });
            const key = `imdbRs.library.${type}.revision`;
            listeners.get(key)(key, '', storage.get(key), true);
        },
        configure(...answers) {
            w.prompt = () => answers.shift();
            w.alert = () => {};
            menus.get('Configure library status')();
        },
        refresh: () => menus.get('Refresh library status')(),
        focus: () => w.dispatchEvent(new w.Event('focus')),
        advance: ms => { now += ms; },
        async settle() {
            for (let i = 0; i < 20; i++) {
                await Promise.resolve();
                frames.splice(0).forEach(fn => fn());
            }
            assert.equal(frames.length, 0, 'DOM work must settle');
        }
    };
}

function respond(request, data) {
    request.onload({ status: 200, responseText: JSON.stringify(data) });
}

for (const [type, service] of Object.entries(services)) {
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
        page.button(type).click();
        assert.match(page.opened.at(-1), /\/add\/new\?/);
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
        page.button(type).click();
        assert.ok(page.opened.at(-1).endsWith('/' + type + '-2'));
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
            h.button(type).click();
            assert.equal(h.opened.at(-1), `https://${service.toLowerCase()}.example.com/${type === 'tv' ? 'series' : 'movie'}/${type}-2`);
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

test('one menu refresh updates both services and clears successful cached status', async t => {
    const h = setup(t);
    await h.settle();
    for (const type of Object.keys(services)) respond(h.pending(type)[0], rows(type, 1));
    await h.settle();
    h.refresh();
    for (const [type, service] of Object.entries(services)) {
        assert.equal(h.storage.has(cacheKey(type)), false);
        assert.equal(h.button(type).textContent, service);
    }
    await h.settle();
    assert.equal(h.requests.length, 4, 'exactly one new request per displayed service');
    for (const type of Object.keys(services)) respond(h.pending(type)[1], []);
    await h.settle();
    for (const type of Object.keys(services)) assert.match(h.button(type).title, /Not in library/);
});

for (const type of Object.keys(services)) {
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
        const answers = Object.keys(services).flatMap(service => service === type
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
    const types = Object.keys(services);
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
