const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { page, source: core } = require('../test-support/dom.cjs');

const loader = fs.readFileSync(path.join(__dirname, '..', 'imdb-radarr-sonarr-loader.user.js'), 'utf8');
const version = source => source.match(/^\/\/ @version\s+(\d+\.\d+\.\d+)$/m)[1];
const running = version(loader);
const published = running.replace(/\d+$/, patch => String(Number(patch) + 3));
const releaseUrl = 'https://api.github.com/repos/gusthedev/imdb-radarr-sonarr-userscript/contents/loader-version.txt?ref=main';
const profileKey = 'imdbRsLoader.profile.v1';
const installedKey = 'imdbRsLoader.installed.v1';
const hour = 60 * 60_000;

function installation(t) {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
    const storage = new Map([
        ['imdbRsLoader.sharedCore.source.v2', core],
        ['imdbRsLoader.sharedCore.lastAttempt.v2', Date.now()],
        [profileKey, { radarrBaseUrl: 'https://movies.invalid', sonarrBaseUrl: 'https://tv.invalid', excludedDomains: [] }],
        ['imdbRs.library.movie.key', 'synthetic-secret']
    ]);
    const listeners = [];
    const requests = [];
    function tab(scriptVersion = running, stamp = 100) {
        const { w, settle } = page(t, '<article><a href="https://thetvdb.com/series/private-title">Title</a></article>',
            'https://catalog.example.org/search?query=private-title');
        const menus = new Map();
        const proto = w.HTMLDialogElement.prototype;
        proto.showModal ??= function () { this.open = true; };
        proto.close ??= function () { this.open = false; this.dispatchEvent(new w.Event('close')); };
        w.Date.now = () => Date.now();
        w.setTimeout = setTimeout;
        w.clearTimeout = clearTimeout;
        w.GM_info = { script: { version: scriptVersion } };
        if (stamp !== null) w.GM_info.script.lastModified = stamp;
        w.GM_getValue = (key, fallback) => storage.has(key) ? storage.get(key) : fallback;
        function changed(key, previous, value) {
            for (const listener of listeners) {
                if (listener.key === key) queueMicrotask(() => listener.fn(key, previous, value, listener.w !== w));
            }
        }
        w.GM_setValue = (key, value) => {
            const previous = storage.get(key);
            storage.set(key, value);
            changed(key, previous, value);
        };
        w.GM_deleteValue = key => {
            const previous = storage.get(key);
            if (storage.delete(key)) changed(key, previous, undefined);
        };
        w.GM_addValueChangeListener = (key, fn) => listeners.push({ key, fn, w });
        w.GM_registerMenuCommand = (key, fn) => menus.set(key, fn);
        w.GM_xmlhttpRequest = request => { requests.push(request); };
        w.open = () => assert.fail('a loader check must stay in this tab');
        w.eval(loader);
        const dialog = () => w.document.getElementById('imdb-rs-settings')?.shadowRoot.querySelector('dialog');
        return {
            w, settle, open: () => menus.get('IMDb settings')(),
            text: () => dialog()?.textContent || '',
            manual(trusted = true) {
                const button = [...dialog().querySelectorAll('button')].find(b => b.textContent === 'Check loader now');
                assert.ok(button, 'Settings includes the manual check');
                button.onclick({ isTrusted: trusted });
            },
            wake() {
                w.dispatchEvent(new w.Event('focus'));
                w.dispatchEvent(new w.Event('pageshow'));
                w.document.dispatchEvent(new w.Event('visibilitychange'));
            }
        };
    }
    async function advance(h, ms = 101) {
        await h.settle();
        t.mock.timers.tick(ms);
        await h.settle();
    }
    return { tab, requests, storage, advance };
}

function respond(request, responseText = published + '\n', status = 200) {
    request.onload({ status, responseText, finalUrl: releaseUrl });
}

test('Settings checks only public loader metadata in this tab and distinguishes published from installed', async t => {
    const { tab, advance, requests } = installation(t);
    const h = tab();
    h.wake();
    await advance(h);
    assert.equal(requests.length, 0);
    h.open();
    assert.ok(h.text().includes('Loader ' + running));
    assert.ok(h.text().includes('Active core ' + version(core)));
    await advance(h);
    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.equal(request.url, releaseUrl);
    assert.equal(request.method, 'GET');
    assert.equal(request.timeout, 15_000);
    assert.equal(request.anonymous, true);
    assert.equal(request.redirect, 'error');
    assert.equal(request.nocache, true);
    assert.equal(request.data, undefined);
    assert.doesNotMatch(JSON.stringify(request), /catalog\.example|private-title|movies\.invalid|tv\.invalid|synthetic-secret/i);
    assert.doesNotMatch(Object.keys(request.headers || {}).join(' '), /cookie|authorization|x-api-key|referer|origin/i);
    respond(request);
    await h.settle();
    assert.ok(h.text().includes('Loader ' + published + ' available'));
    assert.doesNotMatch(h.text(), /installed.*reload|Reload this tab/i);
    h.manual(false);
    h.wake();
    await advance(h, hour * 2);
    assert.equal(requests.length, 1, 'untrusted clicks, wakeups and idle time never start a check');
    h.w.GM_info.script = { version: published, lastModified: 200 };
    h.wake();
    assert.ok(h.text().includes('Loader ' + running + ' · Active core'));
    assert.ok(h.text().includes('Loader ' + published + ' installed'));
    assert.match(h.text(), /Reload this tab/);
    assert.doesNotMatch(h.text(), /available/);
});

test('open checks share the hourly limit across tabs and manual checks bypass it', async t => {
    const { tab, advance, requests } = installation(t);
    const first = tab(), second = tab(), third = tab(), fourth = tab();
    first.open();
    second.open();
    await advance(first);
    assert.equal(requests.length, 1, 'only one request across overlapping Settings opens');
    first.manual();
    await advance(first);
    assert.equal(requests.length, 1, 'a manual click during an existing check is coalesced');
    respond(requests[0]);
    await first.settle();
    await advance(first, hour - 1_000);
    third.open();
    await advance(third);
    assert.equal(requests.length, 1);
    assert.ok(third.text().includes('Loader ' + published + ' available'), 'fresh Settings uses the shared result');
    third.manual();
    await advance(third);
    assert.equal(requests.length, 2);
    respond(requests[1], running + '\n');
    await third.settle();
    assert.doesNotMatch(third.text(), /Reload this tab/);
    await advance(third, hour + 1);
    fourth.open();
    await advance(fourth);
    assert.equal(requests.length, 3);
});

test('a verified downgrade moves the reload notice to the tab still running the higher version', async t => {
    const { tab, advance, requests } = installation(t);
    const oldTab = tab();
    oldTab.open();
    await advance(oldTab);
    respond(requests[0]);
    await oldTab.settle();
    const updated = tab(published, 200);
    updated.open();
    oldTab.wake();
    await advance(oldTab);
    assert.ok(oldTab.text().includes('Loader ' + published + ' installed'));
    assert.match(oldTab.text(), /Reload this tab/);
    const downgraded = tab(running, 300);
    downgraded.open();
    oldTab.wake();
    await advance(oldTab);
    assert.ok(oldTab.text().includes('Loader ' + published + ' available'));
    assert.doesNotMatch(oldTab.text(), /Reload this tab/);
    assert.doesNotMatch(downgraded.text(), /Reload this tab/);
    assert.ok(updated.text().includes('Loader ' + published + ' · Active core'));
    assert.ok(updated.text().includes('Loader ' + running + ' installed. Reload this tab'));
    updated.wake();
    oldTab.wake();
    await advance(oldTab);
    assert.doesNotMatch(oldTab.text(), /Reload this tab/, 'stale metadata must not undo the downgrade');
    assert.match(updated.text(), /Reload this tab/);
    tab(published, 400);
    await updated.settle();
    assert.doesNotMatch(updated.text(), /Reload this tab/, 'restoring the running version clears the notice');
    assert.equal(requests.length, 1);
});

test('live metadata can confirm a downgrade independent of the public release and network', async t => {
    const { tab, advance, requests } = installation(t);
    const higher = tab(published, 200);
    higher.open();
    await advance(higher);
    respond(requests[0], running);
    await higher.settle();
    assert.doesNotMatch(higher.text(), /Reload this tab/, 'an older public release proves nothing locally');
    for (const lastModified of [undefined, 0, 100, 200]) {
        higher.w.GM_info.script = { version: running, lastModified };
        higher.wake();
        assert.doesNotMatch(higher.text(), /Reload this tab/);
    }
    higher.w.GM_info.script = { version: running, lastModified: 300 };
    higher.wake();
    assert.ok(higher.text().includes('Loader ' + running + ' installed. Reload this tab'));
    higher.manual();
    await advance(higher);
    requests[1].onerror();
    await higher.settle();
    assert.match(higher.text(), /Loader check failed/);
    assert.match(higher.text(), /Reload this tab/);
});

test('only a later live reinstall of the running version clears a saved downgrade', t => {
    const { tab, storage } = installation(t);
    const higher = tab(published, 100);
    higher.open();
    tab(running, 200);
    for (const lastModified of [undefined, 100, 200, 300]) {
        higher.w.GM_info.script = { version: published, lastModified };
        higher.wake();
        assert.equal(higher.text().includes('Reload this tab'), lastModified !== 300);
    }
    assert.equal(storage.get(installedKey).version, running, 'refresh never rewrites installation history');
});

test('a lower saved version needs a later timestamp than the running tab to prompt reload', async t => {
    const { tab, storage } = installation(t);
    const dated = tab(published, 200);
    const undated = tab(published, null);
    for (const lastModified of [undefined, -1, 100, 200, 300]) {
        storage.set(installedKey, { version: running, lastModified });
        dated.open();
        undated.open();
        assert.equal(dated.text().includes('Reload this tab'), lastModified === 300);
        assert.doesNotMatch(undated.text(), /Reload this tab/);
    }
});

for (const [installedStamp, staleStamp] of [[null, null], [200, null], [null, 100], [200, 200]]) {
    test(`a stale startup cannot erase an installation (timestamps ${installedStamp}, ${staleStamp})`, async t => {
        const { tab, storage, advance, requests } = installation(t);
        const old = tab();
        old.open();
        await advance(old);
        respond(requests[0]);
        await old.settle();
        tab(published, installedStamp);
        await old.settle();
        assert.ok(old.text().includes('Loader ' + published + ' installed'));
        const saved = storage.get(installedKey);
        tab(running, staleStamp);
        old.wake();
        await old.settle();
        assert.equal(storage.get(installedKey), saved);
        assert.match(old.text(), /Reload this tab/);
        assert.doesNotMatch(old.text(), /available/);
        assert.equal(requests.length, 1);
    });
}

test('an undated live version cannot mask a newer installation during a manual check', async t => {
    const { tab, advance, requests } = installation(t);
    const old = tab('5.8.0', null);
    old.open();
    await advance(old);
    respond(requests[0]);
    await old.settle();
    old.w.GM_info.script = { version: running };
    old.wake();
    assert.ok(old.text().includes('Loader ' + running + ' installed'));
    tab(published, 200);
    old.manual();
    await advance(old);
    requests[1].onerror();
    await old.settle();
    assert.match(old.text(), /Loader check failed/);
    assert.ok(old.text().includes('Loader ' + published + ' installed'));
});

test('the same version can gain a timestamp and then accept a proven downgrade', async t => {
    const { tab, storage } = installation(t);
    const old = tab();
    tab(published, null);
    assert.equal(storage.get(installedKey).version, published);
    tab(published, 200);
    tab(published, null);
    assert.equal(storage.get(installedKey).lastModified, 200);
    tab(running, 300);
    old.open();
    assert.equal(storage.get(installedKey).version, running);
    assert.doesNotMatch(old.text(), /Reload this tab/);
});

test('offline or invalid responses retain cached versions and never execute the response', async t => {
    const { tab, requests, advance } = installation(t);
    const h = tab();
    h.open();
    await advance(h);
    respond(requests[0]);
    await h.settle();
    const failures = [
        req => req.onerror(),
        req => req.ontimeout(),
        req => respond(req, published, 503),
        req => respond(req, ''),
        req => respond(req, '5.8.beta'),
        req => respond(req, '5.08.10'),
        req => respond(req, '0'.repeat(5000)),
        req => req.onload({ status: 200, responseText: published, finalUrl: 'https://unrelated.invalid/' }),
        req => respond(req, '1.2.3\n4.5.6'),
        req => respond(req, 'globalThis.releasePayloadRan = true;')
    ];
    for (const [index, fail] of failures.entries()) {
        h.manual();
        await advance(h);
        assert.equal(requests.length, index + 2);
        fail(requests.at(-1));
        await h.settle();
        assert.match(h.text(), /Loader check failed/);
        assert.ok(h.text().includes(published), 'retain the last valid response');
        assert.ok(h.text().includes('Active core ' + version(core)));
        assert.doesNotMatch(h.text(), /Reload this tab/);
        assert.equal(h.w.releasePayloadRan, undefined);
    }
    const next = tab();
    next.open();
    await advance(next);
    assert.equal(requests.length, failures.length + 1, 'failed attempts are throttled too');
    assert.ok(next.text().includes(published));
    assert.ok(next.text().includes('Active core ' + version(core)));
});

test('a newly excluded page cannot send a scheduled or manual release check', async t => {
    const { tab, advance, requests, storage } = installation(t);
    const h = tab();
    h.open();
    const profile = storage.get(profileKey);
    storage.set(profileKey, { ...profile, excludedDomains: ['example.org'] });
    await advance(h);
    assert.equal(requests.length, 0);
    h.manual();
    await advance(h);
    assert.equal(requests.length, 0);
});

test('excluding a page mid-request discards the release but preserves the hourly limit', async t => {
    const { tab, advance, requests, storage } = installation(t);
    const key = 'imdbRsLoader.published.v1';
    storage.set(key, { version: running, lastAttempt: Date.now() - hour });
    const h = tab();
    h.open();
    await advance(h);
    const profile = storage.get(profileKey);
    storage.set(profileKey, { ...profile, excludedDomains: ['example.org'] });
    respond(requests[0]);
    await h.settle();
    assert.equal(storage.get(key).version, running);
    storage.set(profileKey, profile);
    const next = tab();
    next.open();
    await advance(next);
    assert.equal(requests.length, 1);
    next.manual();
    await advance(next);
    assert.equal(requests.length, 2);
});

test('a stalled loader check times out and its late response cannot replace a newer release', async t => {
    const { tab, advance, requests } = installation(t);
    const h = tab();
    h.open();
    await advance(h);
    await advance(h, 15_001);
    assert.match(h.text(), /Loader check failed/);
    h.manual();
    await advance(h);
    respond(requests[1]);
    respond(requests[0], '99.0.0');
    await h.settle();
    assert.ok(h.text().includes('Loader ' + published + ' available'));
    assert.doesNotMatch(h.text(), /99\.0\.0/);
});

test('an open Settings dialog reports the active core after a cold start', async t => {
    const { tab, advance, requests, storage } = installation(t);
    storage.delete('imdbRsLoader.sharedCore.source.v2');
    const h = tab();
    h.open();
    await advance(h);
    respond(requests[1], running);
    await h.settle();
    assert.match(h.text(), /Active core none/);
    requests[0].onload({ status: 200, responseText: core });
    assert.ok(h.text().includes('Active core ' + version(core)));
});

test('the title menu opens Settings only on a trusted click and ignores a superseded response', async t => {
    const { tab, advance, requests, storage } = installation(t);
    const h = tab();
    const d = h.w.document;
    d.querySelector('.imdb-rs-more').click();
    const details = d.getElementById('imdb-rs-details').shadowRoot;
    const settings = [...details.querySelectorAll('button')].find(b => b.textContent === 'Settings');
    settings.click();
    assert.equal(h.text(), '');
    settings.onclick({ isTrusted: true });
    await advance(h);
    assert.equal(requests.length, 1);
    storage.set('imdbRsLoader.published.v1', { version: published, lastAttempt: Date.now() });
    respond(requests[0], running);
    await h.settle();
    assert.ok(h.text().includes('Loader ' + published + ' available'));
    assert.doesNotMatch(h.text(), /Reload this tab/);
    assert.equal(storage.get('imdbRsLoader.sharedCore.source.v2'), core);
});
