const { JSDOM } = require('jsdom');
const test = require('node:test');
const assert = require('node:assert/strict');
const { source, setup, actions, providerButton, destination } = require('../test-support/dom.cjs');

function assertInstanceVersion(w, scriptSource = source) {
    const header = scriptSource.match(/^\/\/ ==UserScript==\r?\n([\s\S]*?)^\/\/ ==\/UserScript==[ \t]*\r?$/m)?.[1] || '';
    const versions = [...header.matchAll(/^\/\/[ \t]*@version[ \t]+([^\r\n]*)/gm)];
    assert.equal(versions.length, 1, 'The core must declare one metadata version');
    assert.equal(w[Symbol.for('shared.imdb.radarr.sonarr.instance')].version,
        versions[0][1].trim(), 'Runtime instance version must match userscript @version');
}

test('normal runtime instance reports the metadata version', async t => {
    const h = setup(t, '', 'https://www.google.com/search?q=film');
    await h.settle();
    assertInstanceVersion(h.w);
});

test('href hydration and replacement work without timed startup rescans', async t => {
    const h = setup(t, '<article><a href="/redirect"><h3>Film</h3></a></article>', 'https://www.google.com/search?q=film');
    await h.settle();
    assert.deepEqual(h.timers, [], 'startup must not schedule full-page rescans');
    const anchor = h.w.document.querySelector('a');
    anchor.href = 'https://imdb.com/title/tt123/';
    await h.settle();
    assert.equal(h.w.document.querySelectorAll('article .mdblist-btn').length, 2);
    anchor.href = 'https://themoviedb.org/movie/77-film';
    await h.settle();
    assert.equal(h.w.document.querySelectorAll('article .mdblist-btn').length, 1);
    assert.equal(h.w.document.querySelector('button').textContent, 'Radarr');
    anchor.href = 'https://example.org/not-a-title';
    await h.settle();
    assert.equal(h.w.document.querySelectorAll('article .mdblist-btn').length, 0);
    assert.deepEqual(h.timers, []);
});

for (const url of ['https://www.google.com/search?q=show', 'https://duckduckgo.com/?q=show', 'https://example.org/']) {
    test(`late result insertion and text hydration work on ${new URL(url).hostname}`, async t => {
        const h = setup(t, '<article><a href="/movie/77">Unrelated local link</a></article>', url);
        await h.settle();
        assert.equal(h.w.document.querySelectorAll('.mdblist-btn').length, 0);
        h.w.document.body.insertAdjacentHTML('beforeend', '<article id="result"><a href="https://imdb.com/title/tt123/"><h3>Show</h3></a></article>');
        await h.settle();
        const result = h.w.document.getElementById('result');
        assert.equal(result.querySelectorAll('.mdblist-btn').length, 2);
        result.querySelector('h3').firstChild.data = 'Show (TV Series)';
        await h.settle();
        assert.equal(result.querySelectorAll('.mdblist-btn').length, 1);
        assert.equal(result.querySelector('button').textContent, 'Sonarr');
        assert.deepEqual(h.timers, []);
    });
}

for (const [url, titlePath, descendantPath] of [
    ['https://www.imdb.com/chart/top/', '/title/tt123/', '/title/tt123/episodes/'],
    ['https://www.themoviedb.org/movie', '/movie/77-film', '/movie/77-film/cast'],
    ['https://thetvdb.com/series', '/series/a-show', '/series/a-show/episodes/123'],
    ['https://thetvdb.com/movies', '/movies/a-film', '/movies/a-film/people/123']
]) {
    test(`provider listing/title/descendant navigation stays page-only on ${new URL(url).hostname}`, async t => {
        const h = setup(t, '<h1>A Show</h1><a href="https://imdb.com/title/tt123/">Related title</a>', url);
        await h.settle();
        assert.equal(providerButton(h.w.document), undefined);
        h.w.history.pushState({}, '', titlePath);
        await h.settle();
        assert.ok(providerButton(h.w.document));
        // Metadata can arrive separately from navigation, including a delayed type attribute.
        h.w.document.head.insertAdjacentHTML('beforeend', '<script type="text/plain">{"@type":"TVSeries"}</script>');
        await h.settle();
        h.w.document.querySelector('script').type = 'application/ld+json';
        await h.settle();
        assert.equal(providerButton(h.w.document).textContent,
            (url.includes('thetvdb') ? 'Search ' : 'Add to ') + (titlePath.includes('/movie') ? 'Radarr' : 'Sonarr'));
        h.w.history.replaceState({}, '', descendantPath);
        await h.settle();
        assert.equal(providerButton(h.w.document), undefined);
        assert.equal(h.w.document.querySelectorAll('.mdblist-link-wrap, #mdblist-userscript-styles').length, 0);
        assert.deepEqual(h.timers, []);
    });
}

for (const url of ['https://www.google.com/search?q=film', 'https://www.themoviedb.org/movie/77-film']) {
    test(`page/tab restoration recovers missing controls on ${new URL(url).hostname}`, async t => {
        const h = setup(t, '<article><a href="https://themoviedb.org/movie/77-film"><h3>Film</h3></a></article>', url);
        await h.settle();
        const selector = url.includes('google.com') ? '.mdblist-link-wrap' : '#imdb-rs-page-control';
        for (const event of ['pageshow', 'focus', 'visibilitychange']) {
            h.w.document.querySelector(selector).remove();
            await h.settle();
            assert.equal(h.w.document.querySelector(selector), null);
            const target = event === 'visibilitychange' ? h.w.document : h.w;
            target.dispatchEvent(new h.w.Event(event));
            await h.settle();
            assert.equal(h.w.document.querySelectorAll(selector).length, 1);
            if (url.includes('google.com')) assert.deepEqual(actions(shortcut(h.w.document)), ['Add to Radarr']);
        }
    });
}

for (const hostname of ['www.google.com', 'x.com', 'mobile.twitter.com']) {
    test(`metadata-only version bump fails runtime consistency on ${hostname}`, async t => {
        // Exercise the real core with stale runtime code, not a hardcoded version assertion.
        const bumped = source.replace(/^(\/\/[ \t]*@version[ \t]+)(\d+)/m,
            (_, prefix, major) => `${prefix}${Number(major) + 1}`);
        assert.notEqual(bumped, source);
        const h = setup(t, '', `https://${hostname}/`, {}, bumped);
        await h.settle();
        assert.throws(() => assertInstanceVersion(h.w, bumped), {
            code: 'ERR_ASSERTION', message: /Runtime instance version must match userscript @version/
        });
    });
}

test('core evaluated by an existing loader does nothing on X or Twitter', t => {
    for (const hostname of ['x.com', 'www.x.com', 'twitter.com', 'mobile.twitter.com']) {
        const dom = new JSDOM('<article><a href="https://imdb.com/title/tt123">Film</a></article>', {
            url: `https://${hostname}/example/status/123`, runScripts: 'outside-only'
        });
        t.after(() => dom.window.close());
        const w = dom.window;
        const before = w.document.documentElement.outerHTML;
        const pushState = w.history.pushState, replaceState = w.history.replaceState;
        const unexpected = () => assert.fail('Excluded sites must not initialize page work');
        w.MutationObserver = unexpected;
        w.setTimeout = unexpected;
        w.requestAnimationFrame = unexpected;
        w.addEventListener = unexpected;
        w.IMDB_RS_CONFIG = { readLibrary: unexpected };
        w.eval(source);
        assert.equal(w.document.documentElement.outerHTML, before);
        assert.equal(w.history.pushState, pushState);
        assert.equal(w.history.replaceState, replaceState);
        const instance = w[Symbol.for('shared.imdb.radarr.sonarr.instance')];
        assert.equal(instance.disabled, true, 'Legacy loaders must accept the intentional no-op');
        assertInstanceVersion(w);
    }
});

test('X exclusion does not match unrelated hostnames', async t => {
    for (const hostname of ['examplex.com', 'x.com.example.org', 'twitter.com.example.org']) {
        const h = setup(t, '<article><a href="https://imdb.com/title/tt123">Film</a></article>', `https://${hostname}/`);
        await h.settle();
        assert.ok(h.w.document.querySelector('.mdblist-link-wrap'));
    }
});

test('irrelevant mutations and script-owned button text cause no document rescans', async t => {
    const h = setup(t, '<article><a href="https://imdb.com/title/tt123"><h3>Film</h3></a></article><div id="clock">0</div>', 'https://www.google.com/search?q=film');
    await h.settle();
    const before = h.scans();
    h.w.document.getElementById('clock').textContent = '1';
    h.w.document.querySelector('.mdblist-btn').textContent = 'Custom status';
    await h.settle();
    assert.equal(h.scans(), before);
});

test('new explicit peers reclassify existing ambiguous results', async t => {
    const h = setup(t, '<article><a href="https://imdb.com/title/tt123"><h3>Film</h3></a></article>', 'https://www.google.com/search?q=film');
    await h.settle();
    assert.equal(h.w.document.querySelectorAll('article .mdblist-btn').length, 2);
    h.w.document.body.insertAdjacentHTML('beforeend', '<article><a href="https://themoviedb.org/movie/77"><h3>Film</h3></a></article>');
    await h.settle();
    assert.equal(h.w.document.querySelector('article').querySelectorAll('.mdblist-btn').length, 1);
    assert.equal(h.w.document.querySelector('article button').textContent, 'Radarr');
});

test('Google hover siblings do not replace an existing control', async t => {
    const h = setup(t, '<article><a href="https://imdb.com/title/tt123"><h3>Film</h3></a></article>', 'https://www.google.com/search?q=film');
    await h.settle();
    const link = h.w.document.querySelector('article a');
    const original = h.w.document.querySelector('.mdblist-link-wrap');
    link.insertAdjacentHTML('afterend', '<span class="google-hover-layer"></span>');
    await h.settle();
    assert.equal(h.w.document.querySelector('.mdblist-link-wrap'), original);
    assert.equal(h.w.document.querySelectorAll('.mdblist-link-wrap').length, 1);
});

test('Google TVDB movie result opens Radarr by title and ignores cast links', async t => {
    const href = 'https://thetvdb.com/movies/gianmarco-soresi-god-forbid';
    const title = 'Gianmarco Soresi: God Forbid';
    const h = setup(t,
        `<section><h3>AI Overview</h3><div><a href="${href}">TheTVDB.com</a></div></section>`
        + `<article id="movie"><a href="${href}"><h3>${title}</h3></a></article>`
        + `<article id="cast"><a href="${href}/people/69550182"><h3>Gianmarco Soresi - God Forbid</h3></a></article>`,
        'https://www.google.com/search?q=tvdb+God+Forbid+gianmarco');
    await h.settle();
    const button = h.w.document.querySelector('#movie button');
    assert.ok(button, 'The main TVDB movie result must get the control');
    assert.equal(button.textContent, 'Radarr');
    assert.equal(h.w.document.querySelectorAll('.mdblist-btn').length, 1);
    assert.equal(destination(button), `https://radarr.example.com/add/new?term=${encodeURIComponent(title)}`);
    h.w.document.querySelector('#movie a').insertAdjacentHTML('afterend', '<span class="google-hover-layer"></span>');
    h.w.dispatchEvent(new h.w.Event('focus'));
    await h.settle();
    assert.equal(h.w.document.querySelector('#movie button'), button);
    assert.equal(h.w.document.querySelectorAll('.mdblist-btn').length, 1);
});

test('numeric TVDB movie IDs do not claim an exact Radarr library match', async t => {
    const h = setup(t, '<h1>Gianmarco Soresi: God Forbid</h1>', 'https://thetvdb.com/movies/377642', {
        readLibrary: async type => {
            assert.equal(type, 'movie');
            return { state: 'ready', rows: [{ tmdbId: 377642, titleSlug: 'unrelated-movie' }] };
        }
    });
    await h.settle();
    const button = providerButton(h.w.document);
    assert.equal(button.textContent, 'Search Radarr');
    assert.match(button.title, /Library status needs an exact ID/);
    const opened = new URL(destination(button));
    assert.equal(opened.pathname, '/add/new');
    assert.equal(opened.searchParams.get('term'), 'Gianmarco Soresi: God Forbid');
});

test('duplicate Google cards keep one stable owner outside flipped headers', async t => {
    const card = id => `<section id="${id}"><div style="transform: scaleY(-1)"><a href="https://imdb.com/title/tt123"><h3>Film</h3></a></div></section>`;
    const h = setup(t, card('first') + card('second'), 'https://www.google.com/search?q=film');
    await h.settle();
    let controls = h.w.document.querySelectorAll('.mdblist-link-wrap');
    assert.equal(controls.length, 1);
    assert.equal(controls[0].previousElementSibling.id, 'first');

    h.w.document.getElementById('first').remove();
    await h.settle();
    controls = h.w.document.querySelectorAll('.mdblist-link-wrap');
    assert.equal(controls.length, 1);
    assert.equal(controls[0].previousElementSibling.id, 'second');
});

for (const delayed of [false, true]) test(`Google title result outranks an AI citation (${delayed ? 'late result' : 'initial page'})`, async t => {
    const overview = '<section id="overview"><h3>AI Overview</h3><div><a href="https://imdb.com/title/tt26598805/">IMDb</a></div></section>';
    const result = '<section id="result"><div style="transform: scaleY(-1)"><a href="https://imdb.com/title/tt26598805/"><h3>Nocturne (TV Series 2026)</h3></a></div></section>';
    const h = setup(t, overview + (delayed ? '' : result), 'https://www.google.com/search?q=nocturne');
    await h.settle();
    if (delayed) {
        assert.ok(h.w.document.querySelector('#overview .mdblist-link-wrap'));
        h.w.document.body.insertAdjacentHTML('beforeend', result);
        await h.settle();
    }
    const wrapper = h.w.document.querySelector('.mdblist-link-wrap');
    assert.equal(h.w.document.querySelectorAll('.mdblist-link-wrap').length, 1);
    assert.equal(wrapper.previousElementSibling?.id, 'result');
    assert.equal(wrapper.textContent, 'Sonarr');

    // Reprocessing the earlier citation must not take the control back.
    h.w.document.querySelector('#overview h3').textContent = 'Updated AI Overview';
    h.w.dispatchEvent(new h.w.Event('focus'));
    await h.settle();
    assert.equal(h.w.document.querySelector('.mdblist-link-wrap'), wrapper);
    assert.equal(h.w.document.querySelectorAll('.mdblist-link-wrap').length, 1);

    h.w.document.getElementById('result').remove();
    await h.settle();
    assert.equal(h.w.document.querySelectorAll('.mdblist-link-wrap').length, 1);
    assert.ok(h.w.document.querySelector('#overview .mdblist-link-wrap'));
});

test('provider metadata is cached, ignores nested recommendations, and follows navigation', async t => {
    const h = setup(t, '<h1>Film</h1><script type="application/ld+json">{"@type":"Movie","url":"https://www.imdb.com/title/tt123/","subjectOf":{"@type":"TVSeries"}}</script><div id="clock">0</div>', 'https://www.imdb.com/title/tt123/');
    await h.settle();
    assert.equal(providerButton(h.w.document).textContent, 'Add to Radarr');
    const before = h.scans();
    h.w.document.getElementById('clock').firstChild.data = '1';
    await h.settle();
    assert.equal(h.scans(), before);
    h.w.history.pushState({}, '', '/title/tt456/');
    h.w.document.querySelector('script').textContent = '{"@type":"TVSeries","url":"https://www.imdb.com/title/tt456/"}';
    await h.settle();
    assert.equal(providerButton(h.w.document).textContent, 'Add to Sonarr');
});

test('library matches exact IDs and opens the existing title instead of the add screen', async t => {
    let calls = 0;
    const h = setup(t, '<h1>Film</h1>', 'https://www.themoviedb.org/movie/77-film', {
        readLibrary: async () => { calls++; return { state: 'ready', rows: [{ id: 3, tmdbId: 77, titleSlug: 'film-77', monitored: true, hasFile: true }] }; }
    });
    await h.settle();
    const button = providerButton(h.w.document);
    assert.equal(button.textContent, '✓ In Radarr');
    assert.match(button.title, /Files available/);
    assert.equal(destination(button), 'https://radarr.example.com/movie/film-77');
    h.w.dispatchEvent(new h.w.Event('focus'));
    await h.settle();
    assert.equal(calls, 1);
});

test('manual refresh replaces a pending core request and ignores its late rejection', async t => {
    const requests = [];
    const h = setup(t, '<h1>Film</h1>', 'https://www.themoviedb.org/movie/77-film', {
        readLibrary: () => new Promise((resolve, reject) => requests.push({ resolve, reject }))
    });
    await h.settle();
    assert.equal(requests.length, 1);
    h.w[Symbol.for('shared.imdb.radarr.sonarr.instance')].refreshLibraryStatus();
    await h.settle();
    assert.equal(requests.length, 2, 'manual refresh must start a new read');
    requests[1].resolve({ state: 'ready', rows: [{ id: 3, tmdbId: 77 }] });
    await h.settle();
    requests[0].reject(new Error('late failure'));
    await h.settle();
    assert.equal(providerButton(h.w.document).textContent, '✓ In Radarr');
    h.w.dispatchEvent(new h.w.Event('focus'));
    await h.settle();
    assert.equal(requests.length, 2);
});

test('nested results own only their own buttons through focus and in-place changes', async t => {
    const html = '<article><a href="https://imdb.com/title/tt1/">First (Movie)</a>'
        + '<ul><li><a href="https://imdb.com/title/tt2/">Second (TV Series)</a></li></ul></article>';
    const h = setup(t, html, 'https://example.org/');
    const d = h.w.document;
    await h.settle();
    assert.deepEqual(actions(d), ['Radarr', 'Sonarr']);
    const second = d.querySelector('li button');
    d.querySelector('article > a').remove();
    h.w.dispatchEvent(new h.w.Event('focus'));
    await h.settle();
    assert.deepEqual(actions(d), ['Sonarr']);
    h.w.dispatchEvent(new h.w.Event('focus'));
    await h.settle();
    assert.equal(d.querySelector('button'), second);
    assert.match(destination(second), /tt2$/);
});

test('a link acting as its own result keeps a single button on focus and removes it with the link', async t => {
    for (const [url, attribute] of [
        ['https://example.org/', 'role="listitem"'],
        ['https://duckduckgo.com/?q=movie', 'data-testid="result"']
    ]) {
        const h = setup(t, `<section><a ${attribute} href="https://imdb.com/title/tt1/">First (Movie)</a></section>`, url);
        const d = h.w.document;
        await h.settle();
        const button = d.querySelector('button');
        h.w.dispatchEvent(new h.w.Event('focus'));
        await h.settle();
        assert.deepEqual(actions(d), ['Radarr']);
        assert.equal(d.querySelector('button'), button);
        d.querySelector('a').remove();
        await h.settle();
        assert.deepEqual(actions(d), []);
    }
});

test('a moved Google link leaves no action behind on the original result', async t => {
    const h = setup(t, '<section></section>' + result('Moved (TV Series)'), google);
    await h.settle();
    const d = h.w.document;
    d.querySelector('section').append(d.querySelector('a'));
    await h.settle();
    assert.deepEqual(actions(d.querySelector('article')), []);
    assert.deepEqual(actions(d.querySelector('section')), ['Sonarr']);
    assert.equal(d.querySelectorAll('[data-promoted]').length, 1);
    const nested = d.createElement('div');
    d.querySelector('section').append(nested);
    nested.append(d.querySelector('a'));
    await h.settle();
    assert.deepEqual(actions(nested), ['Sonarr']);
    assert.equal(d.querySelectorAll('[data-promoted]').length, 1);
});

test('a Google citation gaining a heading cannot keep a stale ID when retargeted', async t => {
    const h = setup(t, '<section><a href="https://imdb.com/title/tt7/">IMDb</a></section>'
        + result('Another (Movie)', 'tt2'), google);
    const d = h.w.document;
    await h.settle();
    const link = d.querySelector('section a');
    link.innerHTML = '<h3>Series (TV Series)</h3>';
    await h.settle();
    link.href = 'https://imdb.com/title/tt8/';
    await h.settle();
    assert.deepEqual(actions(link.parentElement), ['Sonarr']);
    assert.match(destination(link.nextElementSibling.querySelector('button')), /tt8$/);
    assert.equal(shortcut(d).querySelector('select').options.length, 2);
    link.textContent = 'IMDb';
    await h.settle();
    link.href += 'episodes/';
    await h.settle();
    assert.deepEqual(actions(link.parentElement), []);
    assert.match(destination(shortcut(d).querySelector('.mdblist-btn')), /tt2$/);
});

test('Google ignores tracking-only URLs, unrelated headings and distant clock updates', async t => {
    const h = setup(t, '<section><a href="https://imdb.com/title/tt7/">IMDb</a></section>'
        + '<a href="https://imdb.com/title/tt1/" aria-label="Film (movie)">6.0</a>'
        + result('Film', 'tt1') + '<article><a href="https://themoviedb.org/tv/7"><h3>Maze</h3></a></article>'
        + '<aside id="clock">0</aside>', google);
    await h.settle();
    const d = h.w.document, links = d.querySelectorAll('article a'), before = h.scans();
    const computedStyle = h.w.getComputedStyle;
    let reads = 0;
    h.w.getComputedStyle = function (...args) { reads++; return computedStyle.apply(this, args); };
    d.getElementById('clock').textContent = '1';
    await h.settle();
    d.body.insertAdjacentHTML('beforeend', '<section><h2>More news</h2></section>');
    await h.settle();
    for (const link of links) {
        link.search = '?ref=tracking';
        await h.settle();
    }
    assert.equal(h.scans(), before);
    assert.equal(reads, 0);
});

test('Google groups mixed results without rescanning cards or cloning nodes', async t => {
    const h = setup(t, '', 'https://www.google.com/search?q=films');
    await h.settle();
    let ownerScans = 0, clones = 0, cardScans = 0;
    const all = h.w.Element.prototype.querySelectorAll;
    h.w.Element.prototype.querySelectorAll = function (selector) {
        if (selector.includes('imdb.com/title/')) cardScans++;
        return all.call(this, selector);
    };
    const query = h.w.document.querySelectorAll.bind(h.w.document);
    h.w.document.querySelectorAll = selector => {
        if (selector === '.mdblist-link-wrap[data-imdb-rs-control="true"]') ownerScans++;
        return query(selector);
    };
    const clone = h.w.Node.prototype.cloneNode;
    h.w.Node.prototype.cloneNode = function (...args) { clones++; return clone.apply(this, args); };
    h.w.document.body.innerHTML = Array.from({ length: 40 }, (_, i) => i % 2 ? result('Film ' + i, 'tt' + i)
        : '<article><a href="https://themoviedb.org/movie/' + (i + 1) + '"><h3>Film ' + i + '</h3></a></article>').join('');
    await h.settle();
    assert.equal(query('.mdblist-link-wrap').length, 40);
    assert.equal(cardScans, 0, 'the initial link scan already identified every card');
    assert.equal(ownerScans, 0);
    assert.equal(clones, 0);
});

test('staged results are decorated and control text cannot become TV evidence', async t => {
    const h = setup(t, '<article><a href="https://imdb.com/title/tt123"></a></article>', 'https://www.google.com/search?q=film');
    await h.settle();
    h.w.document.querySelector('a').innerHTML = '<h3><span>Film</span> title</h3>';
    await h.settle();
    assert.equal(h.w.document.querySelectorAll('article .mdblist-btn').length, 2);
    h.w.document.querySelector('button').textContent = 'TV Series';
    h.w.dispatchEvent(new h.w.Event('focus'));
    await h.settle();
    assert.equal(h.w.document.querySelectorAll('article .mdblist-btn').length, 2);
    h.w.document.querySelector('a').append(' TV Series');
    await h.settle();
    assert.equal(h.w.document.querySelectorAll('article .mdblist-btn').length, 1);
    assert.equal(h.w.document.querySelector('button').textContent, 'Sonarr');
});

test('library IDs are indexed once and missing IDs and slugs never produce false matches', async t => {
    let idReads = 0, calls = 0;
    const rows = Array.from({length:1000}, (_, i) => ({
        id:i + 1, get tmdbId() { idReads++; return i + 1; }, imdbId:'', tvdbId:0, titleSlug:`film-${i + 1}`
    }));
    const h = setup(t, Array.from({length:20}, (_, i) =>
        `<article><a href="https://themoviedb.org/movie/${1000 - i}">Film ${i}</a></article>`).join('')
        + '<article><a href="https://thetvdb.com/series/a-show">A Show</a></article>', 'https://example.org/', {
        readLibrary: async type => { calls++; return {state:'ready', rows:type === 'movie' ? rows : [{id:9,tvdbId:0}]}; }
    });
    await h.settle();
    assert.equal(idReads, 1000);
    assert.equal(h.w.document.querySelectorAll('.mdblist-btn').length, 21);
    assert.equal([...h.w.document.querySelectorAll('.mdblist-btn')].filter(b => b.textContent === '✓ In Radarr').length, 20);
    assert.match(h.w.document.querySelector('article:last-child button').title, /needs an exact ID/);
    h.w.dispatchEvent(new h.w.Event('focus'));
    await h.settle();
    assert.equal(calls, 1, 'slug-only references cannot use a full library snapshot');
    assert.equal(idReads, 1000);
});

const google = 'https://www.google.com/search?q=movies';
const result = (title, id = 'tt77') => `<article><a href="https://imdb.com/title/${id}/"><h3>${title}</h3></a></article>`;

test('exact IMDb match beats a movie peer and a preferred service without replacing a focused action', async t => {
    const h = setup(t, result('Nocturne') + '<aside><a href="https://themoviedb.org/movie/11"><h3>Nocturne</h3></a></aside>', google, {
        ambiguousImdbBehavior: 'radarr',
        readLibrary: async type => ({ state: 'ready', rows: type === 'movie' ? [] : [{ imdbId: 'tt77', titleSlug: 'nocturne' }] })
    });
    const article = h.w.document.querySelector('article');
    const wrapper = article.querySelector('.mdblist-link-wrap');
    shortcut(h.w.document).querySelector('.search-title button').click();
    article.querySelector('button').focus();
    await h.settle();
    assert.deepEqual(actions(article), ['✓ In Sonarr']);
    assert.equal(wrapper, article.querySelector('.mdblist-link-wrap'));
    assert.equal(h.w.document.activeElement, article.querySelector('button'));
    assert.equal(destination(article.querySelector('button')), 'https://sonarr.example.com/series/nocturne');
});

test('independent IMDb evidence wins over peers, neighboring titles and prose', async t => {
    const examples = [
        ['A (Movie 2026)', ['Radarr']], ['B (TV Movie)', ['Radarr']], ['C (TV Mini Series)', ['Sonarr']],
        ['D (2020–2024)', ['Sonarr']], ['E (Série de TV)', ['Sonarr']], ['F (Película 2023)', ['Radarr']],
        ['怪物 (2023) - IMDb', ['Radarr', 'Sonarr']], ['Film', ['Radarr', 'Sonarr']]
    ];
    const h = setup(t, examples.map(([name], i) => result(name, 'tt' + (i + 1))).join('')
        + '<section><a href="https://themoviedb.org/tv/55"><h3>忍者 (2023)</h3></a></section>'
        + '<section><a href="https://themoviedb.org/movie/11"><h3>C (TV Mini Series)</h3></a></section>', google);
    await h.settle();
    const articles = h.w.document.querySelectorAll('article');
    examples.forEach(([name, expected], i) => assert.deepEqual(actions(articles[i]), expected, name));
    const other = setup(t, '<article><a href="https://imdb.com/title/tt21">First</a> season 2 of another show. '
        + '<a href="https://imdb.com/title/tt22">Second (TV Series)</a></article>', 'https://catalog.example.org');
    await other.settle();
    assert.deepEqual(actions(other.w.document), ['Radarr', 'Sonarr', 'Sonarr']);
});

test('only the edited IMDb result is reprocessed and its existing service button retains focus', async t => {
    const h = setup(t, Array.from({ length: 40 }, (_, i) => result('Title ' + i, 'tt' + i)).join(''), google);
    await h.settle();
    const doc = h.w.document;
    shortcut(doc).querySelector('.search-title button').click();
    const a = doc.querySelector('a');
    const retained = doc.querySelector('.mdblist-btn');
    retained.focus();
    const query = doc.querySelectorAll.bind(doc);
    let scans = 0, writes = 0;
    doc.querySelectorAll = selector => { if (selector.includes('imdb.com/title/')) scans++; return query(selector); };
    const set = h.w.Element.prototype.setAttribute;
    h.w.Element.prototype.setAttribute = function (name, value) {
        if (name === 'aria-label') writes++;
        return set.call(this, name, value);
    };
    a.querySelector('h3').firstChild.data = 'Title (Movie)';
    await h.settle();
    assert.equal(scans, 0);
    assert.equal(writes, 0);
    assert.equal(doc.activeElement, retained);
    assert.deepEqual(actions(a.parentElement), ['Radarr']);
});

test('role headings, delayed accessible labels and removed peers update without refocusing', async t => {
    const h = setup(t, '<article><a href="https://imdb.com/title/tt123"><span role="heading">Same</span></a></article>'
        + '<aside><div><a href="https://themoviedb.org/tv/55"><h3>Same</h3></a></div></aside>', google);
    await h.settle();
    const article = h.w.document.querySelector('article');
    assert.deepEqual(actions(article), ['Sonarr']);
    h.w.document.querySelector('aside div').remove();
    await h.settle();
    assert.deepEqual(actions(article), ['Radarr', 'Sonarr']);
    article.querySelector('a').setAttribute('aria-label', 'Same (TV Series)');
    await h.settle();
    assert.deepEqual(actions(article), ['Sonarr']);
});

test('an IMDb episode opens the parent series or skips a missing identity', async t => {
    const h = setup(t, '<script type="application/ld+json">{"@type":"TVEpisode","partOfSeries":{"url":"/title/tt32/"}}</script>',
        'https://imdb.com/title/tt33/');
    await h.settle();
    assert.equal(destination(providerButton(h.w.document)), 'https://sonarr.example.com/add/new?term=imdb%3Att32');
    h.w.document.querySelector('script').textContent = '{"@type":"TVEpisode"}';
    await h.settle();
    assert.equal(providerButton(h.w.document), undefined);
});

test('duplicate IMDb episode records need a single distinct parent regardless of order', t => {
    const episode = { '@type': 'TVEpisode', url: '/title/tt33/' };
    const parent = id => ({ ...episode, partOfSeries: { url: '/title/' + id + '/' } });
    const show = parent('tt32');
    const page = records => setup(t, '<script type="application/ld+json">'
        + JSON.stringify({ '@graph': records }) + '</script>', 'https://imdb.com/title/tt33/').w.document;
    for (const records of [[episode, show], [show, episode], [parent('tt33'), show, show]]) {
        assert.equal(destination(providerButton(page(records))), 'https://sonarr.example.com/add/new?term=imdb%3Att32');
    }
    assert.equal(providerButton(page([show, parent('tt34')])), undefined);
});

test('IMDb metadata is reused by ID without leaking inferred types or requiring a second library', async t => {
    const memory = new Map(), reads = [];
    const cfg = { getTitleType: id => memory.get(id), rememberTitleType: (id, type) => memory.set(id, type) };
    const p = setup(t, '<script type="application/ld+json">{"@type":"TVSeries"}</script>', 'https://imdb.com/title/tt77/', cfg);
    await p.settle();
    const h = setup(t, result('Same (Movie)'), google, { ...cfg, readLibrary: async type => {
        reads.push(type);
        return { state: 'ready', rows: [] };
    } });
    await h.settle();
    assert.deepEqual(actions(h.w.document), ['Sonarr']);
    assert.deepEqual(reads, ['tv']);
    assert.deepEqual([...memory], [['tt77', 'tv']]);
});

function openDetails(w, button) {
    // jsdom 31 lacks the native dialog methods.
    const proto = w.HTMLDialogElement.prototype;
    proto.showModal ??= function () { this.open = true; };
    proto.close ??= function () { this.open = false; this.dispatchEvent(new w.Event('close')); };
    button.click();
    return w.document.getElementById('imdb-rs-details').shadowRoot.querySelector('dialog');
}

test('options show the decision and actions, support switching and restore focus after close', async t => {
    const reads = [];
    const h = setup(t, result('Nocturne (TV Series)'), google, {
        readLibrary: async type => {
            reads.push(type);
            return { state: 'ready', rows: type === 'tv' ? [{ imdbId: 'tt77', monitored: true, titleSlug: 'show' }] : [] };
        }
    });
    await h.settle();
    const d = h.w.document;
    const more = shortcut(d).querySelector('.imdb-rs-more');
    assert.deepEqual(reads, ['tv']);
    const dialog = openDetails(h.w, more);
    await h.settle();
    assert.deepEqual(reads, ['tv', 'movie']);
    assert.ok(dialog.open);
    assert.match(dialog.textContent, /Exact IMDb ID/);
    assert.match(dialog.textContent, /Nocturne/);
    assert.match(dialog.textContent, /Not in library/);
    assert.doesNotMatch(dialog.textContent, /Checking library/);
    assert.match(dialog.textContent, /Monitored · No files yet/);
    const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
    assert.equal(destination(dialog.querySelector('[data-service="movie"]')), 'https://radarr.example.com/add/new?term=imdb%3Att77');
    assert.equal(dialog.open, false);
    await closed;
    assert.equal(shortcut(d).activeElement, more);
    assert.equal(d.getElementById('imdb-rs-details'), null);
});

test('an excluded domain is intentionally inactive for older loaders', t => {
    const h = setup(t, result('Movie'), 'https://private.example.org/', { excludedDomains: ['example.org'] });
    assertInstanceVersion(h.w);
    assert.equal(h.w[Symbol.for('shared.imdb.radarr.sonarr.instance')].disabled, true);
    assert.equal(h.w.document.querySelector('button, style'), null);
});

test('a synopsis inside an IMDb link does not override an ambiguous heading or an accessible label', t => {
    const html = '<article><a href="https://imdb.com/title/tt1"><h3>Fargo (1996) - IMDb</h3>'
        + '<p>This film inspired a new TV series.</p></a></article>';
    assert.deepEqual(actions(setup(t, html, google).w.document), ['Radarr', 'Sonarr']);
    const labeled = html.replace('<a ', '<a aria-label="Fargo (film)" ');
    assert.deepEqual(actions(setup(t, labeled, google).w.document), ['Radarr']);
});

test('single-result synopses are not labels, standalone types and schema metadata count', async t => {
    const h = setup(t, [
        '<article><a href="https://imdb.com/title/tt1"><h3>A</h3></a><p>Based on a TV series from 2020.</p></article>',
        '<article><a href="https://imdb.com/title/tt2"><h3>B</h3></a><span>2024 · Movie</span></article>',
        '<article itemtype="https://schema.org/TVSeries"><a href="https://imdb.com/title/tt3"><h3>C</h3></a></article>'
    ].join(''), google);
    await h.settle();
    const [a,b,c] = h.w.document.querySelectorAll('article');
    assert.deepEqual(actions(a), ['Radarr', 'Sonarr']);
    assert.deepEqual(actions(b), ['Radarr']);
    assert.deepEqual(actions(c), ['Sonarr']);
    c.setAttribute('itemtype', 'https://schema.org/Movie');
    await h.settle();
    assert.deepEqual(actions(c), ['Radarr']);
});

test('a search tab picks up a newly confirmed type when focus returns', async t => {
    let type, stored;
    const h = setup(t, result('Same title'), google, {
        getTitleType: () => type, resetTitleCache() { type = stored; }
    });
    await h.settle();
    assert.deepEqual(actions(h.w.document), ['Radarr', 'Sonarr']);
    stored = 'movie';
    h.w.dispatchEvent(new h.w.Event('focus'));
    await h.settle();
    assert.deepEqual(actions(h.w.document), ['Radarr']);
});

test('an unrelated site gets no style or history patch before a media link appears', async t => {
    const h = setup(t, '<p>Example</p>', 'https://catalog.example.org/');
    await h.settle();
    assert.equal(h.w.document.getElementById('mdblist-userscript-styles'), null);
    assert.equal(Object.hasOwn(h.w.history, 'pushState'), false);
    h.w.document.body.insertAdjacentHTML('beforeend', result('Movie (Film)'));
    await h.settle();
    assert.ok(h.w.document.getElementById('mdblist-userscript-styles'));
    assert.deepEqual(actions(h.w.document), ['Radarr']);
});

test('year and full provider suffix distinguish same-name movies and shows', async t => {
    const h = setup(t, result('The Bridge (2021) - IMDb', 'tt21') + result('The Bridge (2011) - IMDb', 'tt11')
        + '<aside><a href="https://www.themoviedb.org/movie/21"><h3>The Bridge (2021) — The Movie Database (TMDB)</h3></a></aside>'
        + '<section><a href="https://thetvdb.com/series/the-bridge"><h3>The Bridge (2011) | TheTVDB.com</h3></a></section>', google);
    await h.settle();
    const [film, series] = h.w.document.querySelectorAll('article');
    assert.deepEqual(actions(film), ['Radarr']);
    assert.deepEqual(actions(series), ['Sonarr']);
});

const shortcut = d => d.getElementById('imdb-rs-page-control')?.shadowRoot;

test('late TVDB IDs update both Google controls and clear stale Sonarr matches', async t => {
    const h = setup(t, '<article><a href="https://thetvdb.com/series/meridian"><h3>Meridian</h3></a></article>',
        'https://www.google.com/search?q=meridian', {
            readLibrary: async () => ({ state: 'ready', rows: [{ tvdbId: 42, titleSlug: 'my-meridian' }] })
        });
    const d = h.w.document;
    const link = d.querySelector('article a');
    async function check(inlineLabel, shortcutLabel, path) {
        await h.settle();
        for (const [root, label] of [[d.querySelector('article'), inlineLabel], [shortcut(d), shortcutLabel]]) {
            assert.deepEqual(actions(root), [label]);
            assert.equal(destination(root.querySelector('.mdblist-btn')), 'https://sonarr.example.com' + path);
        }
    }
    await check('Sonarr', 'Search Sonarr', '/add/new?term=Meridian');
    link.dataset.seriesId = '42';
    await check('✓ In Sonarr', '✓ In Sonarr', '/series/my-meridian');
    link.dataset.tvdbId = '43';
    await check('Sonarr', 'Add to Sonarr', '/add/new?term=tvdb%3A43');
    link.dataset.tvdbId = 'invalid';
    await check('✓ In Sonarr', '✓ In Sonarr', '/series/my-meridian');
    delete link.dataset.seriesId;
    await check('Sonarr', 'Search Sonarr', '/add/new?term=Meridian');
});

test('TVDB ignores invalid duplicates before the first valid ID of each query key', t => {
    const queries = ['id=&id=45&ID=47', 'id=bad&ID=45&seriesid=47', 'seriesid=bad&SeriesID=45'];
    const html = queries.map(query => '<article><a href="https://thetvdb.com/series/show?'
        + query + '" data-tvdb-id="46">Show</a></article>').join('');
    const d = setup(t, html, 'https://catalog.example.org/').w.document;
    assert.deepEqual([...d.querySelectorAll('.mdblist-btn')].map(destination),
        queries.map(() => 'https://sonarr.example.com/add/new?term=tvdb%3A45'));
});

test('late TVDB IDs respect URL precedence on a generic page and ignore unrelated links', async t => {
    const h = setup(t, '<article><a href="https://thetvdb.com/series/meridian?id=12">Meridian</a></article>'
        + '<aside><a href="/about">About</a></aside>', 'https://catalog.example.org/');
    await h.settle();
    const d = h.w.document;
    const link = d.querySelector('article a');
    const target = () => destination(d.querySelector('article .mdblist-btn'));
    const before = h.scans();
    d.querySelector('aside a').dataset.tvdbId = '99';
    await h.settle();
    assert.equal(h.scans(), before);
    assert.deepEqual(actions(d.querySelector('aside')), []);
    link.dataset.tvdbId = '21';
    await h.settle();
    assert.match(target(), /term=tvdb%3A12$/);
    link.search = '';
    await h.settle();
    assert.match(target(), /term=tvdb%3A21$/);
    link.dataset.tvdbId = '22';
    await h.settle();
    assert.match(target(), /term=tvdb%3A22$/);
    delete link.dataset.tvdbId;
    await h.settle();
    assert.match(target(), /term=Meridian$/);
});

test('a numeric TVDB slug can gain a query ID that overrides its data attribute', async t => {
    const h = setup(t, '<article><a href="https://thetvdb.com/series/42" data-tvdb-id="123">Series</a></article>', google);
    const d = h.w.document;
    await h.settle();
    const term = () => destination(shortcut(d).querySelector('.mdblist-btn'));
    assert.match(term(), /tvdb%3A123$/);
    d.querySelector('a').search = '?id=42';
    await h.settle();
    assert.match(term(), /tvdb%3A42$/);
});

test('late TVDB IDs restore an earlier Google duplicate when the winning link changes ID', async t => {
    const h = setup(t, '<article id="first"><a href="https://thetvdb.com/series/12">Meridian</a></article>'
        + '<article id="winner"><a href="https://thetvdb.com/series/meridian" data-tvdb-id="12"><h3>Meridian</h3></a></article>',
        'https://www.google.com/search?q=meridian');
    await h.settle();
    const d = h.w.document;
    const first = d.getElementById('first'), winner = d.getElementById('winner');
    assert.deepEqual(actions(first), []);
    assert.deepEqual(actions(winner), ['Sonarr']);
    winner.querySelector('a').dataset.tvdbId = '34';
    await h.settle();
    assert.deepEqual(actions(first), ['Sonarr']);
    assert.match(destination(first.querySelector('.mdblist-btn')), /term=tvdb%3A12$/);
    assert.match(destination(winner.querySelector('.mdblist-btn')), /term=tvdb%3A34$/);
    assert.equal(shortcut(d).querySelector('select').options.length, 2);
});

test('late TVDB IDs on a legacy series link supply and withdraw the IMDb peer hint', async t => {
    const h = setup(t, result('Meridian') + '<article><a href="https://thetvdb.com/index.php?tab=series"><h3>Meridian</h3></a></article>',
        'https://duckduckgo.com/?q=meridian');
    await h.settle();
    const [imdb, tvdb] = h.w.document.querySelectorAll('article');
    const link = tvdb.querySelector('a');
    assert.deepEqual(actions(imdb), ['Radarr', 'Sonarr']);
    assert.deepEqual(actions(tvdb), []);
    link.dataset.seriesId = '42';
    await h.settle();
    assert.deepEqual(actions(imdb), ['Sonarr']);
    assert.match(destination(tvdb.querySelector('.mdblist-btn')), /term=tvdb%3A42$/);
    delete link.dataset.seriesId;
    await h.settle();
    assert.deepEqual(actions(imdb), ['Radarr', 'Sonarr']);
    assert.deepEqual(actions(tvdb), []);
});

test('late TVDB IDs keep the selected Google series through a pending library response', async t => {
    let complete;
    const h = setup(t, '<article><a href="https://thetvdb.com/series/first"><h3>First</h3></a></article>'
        + '<article><a href="https://thetvdb.com/series/second"><h3>Second</h3></a></article>', google,
        { readLibrary: () => new Promise(resolve => { complete = resolve; }) });
    await h.settle();
    const d = h.w.document, root = shortcut(d), picker = root.querySelector('select');
    picker.selectedIndex = 1;
    picker.dispatchEvent(new h.w.Event('change'));
    const link = d.querySelector('article:last-of-type a');
    link.dataset.tvdbId = '42';
    await h.settle();
    assert.match(destination(root.querySelector('.mdblist-btn')), /term=tvdb%3A42$/);
    link.dataset.tvdbId = '43';
    await h.settle();
    complete({ state: 'ready', rows: [{ tvdbId: 42, titleSlug: 'old' }] });
    await h.settle();
    assert.equal(picker.selectedOptions[0].textContent, 'Second');
    assert.deepEqual(actions(root), ['Add to Sonarr']);
    assert.match(destination(root.querySelector('.mdblist-btn')), /term=tvdb%3A43$/);
});

test('a Google series shortcut shares the lookup, shows the exact hit and restores inline controls when dismissed', async t => {
    let complete, requests = 0;
    const h = setup(t, result('Nocturne (TV Series 2026', 'tt26598805'),
        'https://www.google.com/search?q=Nocturne+TV+Series+IMDb', {
            readLibrary: () => new Promise(resolve => { requests++; complete = resolve; })
        });
    await h.settle();
    const d = h.w.document;
    const root = shortcut(d);
    assert.ok(root);
    const button = root.querySelector('.mdblist-btn');
    assert.equal(button.textContent, 'Add to Sonarr');
    assert.equal(root.querySelector('strong').textContent, 'Nocturne (2026)');
    assert.ok(d.querySelector('article [data-promoted]'));
    assert.equal(requests, 1);
    complete({ state: 'ready', rows: [{ imdbId:'tt26598805', titleSlug:'nocturne' }] });
    await h.settle();
    assert.equal(root.querySelector('.mdblist-btn'), button);
    assert.equal(button.textContent, '✓ In Sonarr');
    assert.equal(destination(button), 'https://sonarr.example.com/series/nocturne');
    root.querySelector('.search-title button').click();
    h.w.dispatchEvent(new h.w.Event('focus'));
    await h.settle();
    assert.equal(shortcut(d), undefined);
    assert.equal(d.querySelector('[data-promoted]'), null);
    assert.deepEqual(actions(d), ['✓ In Sonarr']);
});

for (const manual of [false, true]) {
    test(`Google keeps the focused shortcut during result replacement and a library ${manual ? 'refresh' : 'reply'}`, async t => {
        const card = result('Nocturne (TV Series 2026)', 'tt26');
        const reads = [];
        const h = setup(t, card, 'https://www.google.com/search?q=nocturne', {
            readLibrary: () => new Promise(resolve => reads.push(resolve))
        });
        await h.settle();
        const d = h.w.document;
        const button = shortcut(d).querySelector('.mdblist-btn');
        button.focus();
        d.querySelector('article').outerHTML = card;
        if (manual) {
            // Refresh before the observer sees the replacement.
            h.w[Symbol.for('shared.imdb.radarr.sonarr.instance')].refreshLibraryStatus();
        }
        // Let promises and observers finish while the render frame is still pending.
        await new Promise(setImmediate);
        assert.equal(h.frames.length, 1);
        assert.equal(reads.length, manual ? 2 : 1);
        reads.at(-1)({ state: 'ready', rows: [{ imdbId: 'tt26', titleSlug: 'nocturne' }] });
        await new Promise(setImmediate);
        assert.ok(button.isConnected);
        assert.equal(h.frames.length, 1);
        await h.settle();
        assert.equal(shortcut(d).activeElement, button);
        assert.deepEqual(actions(shortcut(d)), ['✓ In Sonarr']);
        assert.equal(d.querySelectorAll('article [data-promoted]').length, 1);
        assert.equal(reads.length, manual ? 2 : 1);
        d.querySelector('article').remove();
        await h.settle();
        assert.equal(shortcut(d), undefined);
    });
}

test('same-name Google releases have a working picker and year-specific queries follow navigation', async t => {
    const h = setup(t, result('Nocturne (TV Series 2026– )', 'tt26') + result('Nocturne (TV Series 2019)', 'tt19'),
        'https://www.google.com/search?q=nocturne');
    await h.settle();
    const d = h.w.document;
    const picker = shortcut(d).querySelector('select');
    assert.equal(picker.options.length, 2);
    assert.deepEqual([...picker.options].map(o => o.textContent), ['Nocturne (2026)', 'Nocturne (2019)']);
    assert.equal(picker.hidden, false);
    picker.selectedIndex = 1;
    picker.dispatchEvent(new h.w.Event('change'));
    assert.match(destination(shortcut(d).querySelector('.mdblist-btn')), /tt19$/);
    h.w.history.pushState({}, '', '/search?q=nocturne+2026');
    await h.settle();
    assert.equal(shortcut(d).querySelector('select').options.length, 2);
    assert.match(destination(shortcut(d).querySelector('.mdblist-btn')), /tt26$/);
    h.w.history.replaceState({}, '', '/search?q=weather');
    await h.settle();
    assert.equal(shortcut(d).querySelector('select').options.length, 2);
    assert.equal(d.querySelectorAll('[data-promoted]').length, 1);
});

test('a library hit cannot hide a different IMDb ID with the same title, type and year', async t => {
    let complete;
    const h = setup(t, result('Example (Movie 2024)', 'tt11') + result('Example (Movie 2024)', 'tt12'),
        google, { readLibrary: () => new Promise(resolve => { complete = resolve; }) });
    await h.settle();
    const root = shortcut(h.w.document), picker = root.querySelector('select');
    picker.selectedIndex = 0;
    picker.dispatchEvent(new h.w.Event('change'));
    complete({ state: 'ready', rows: [{ imdbId: 'tt12', titleSlug: 'different-film' }] });
    await h.settle();
    assert.equal(picker.options.length, 2);
    assert.match(destination(root.querySelector('.mdblist-btn')), /tt11$/);
    picker.value = 'imdb:tt12:unknown';
    picker.dispatchEvent(new h.w.Event('change'));
    assert.match(destination(root.querySelector('.mdblist-btn')), /movie\/different-film$/);
});

test('a third provider result cannot collapse two distinct IMDb titles into one choice', async t => {
    const pair = result('Example (Movie 2024)', 'tt11') + result('Example (Movie 2024)', 'tt12');
    const other = '<article><a href="https://themoviedb.org/movie/17"><h3>Example (2024)</h3></a></article>';
    for (const cards of [other + pair, pair + other]) {
        const h = setup(t, cards, google);
        await h.settle();
        const root = shortcut(h.w.document);
        const labels = [...root.querySelectorAll('option')].map(option => option.textContent);
        assert.deepEqual(labels.sort(), ['Example (2024) · IMDb tt11', 'Example (2024) · IMDb tt12', 'Example (2024) · TMDB 17']);
        h.w.document.querySelector('a[href*="tt11"]').closest('article').remove();
        await h.settle();
        assert.equal(root.querySelectorAll('option').length, 1);
        assert.equal(root.querySelector('strong').textContent, 'Example (2024)');
    }
});

test('Google switches to the remaining result and removes the shortcut only after the last one leaves', async t => {
    const h = setup(t, result('Some other movie (Movie 2023)', 'tt21') + result('Arrival (2016) - IMDb', 'tt22'),
        'https://www.google.com/search?q=Arrival+2016+imdb', {
            readLibrary: async type => ({ state:'ready', rows: type === 'movie' ? [{ imdbId:'tt22', titleSlug:'arrival' }] : [] })
        });
    await h.settle();
    const d = h.w.document;
    assert.deepEqual(actions(shortcut(d)), ['✓ In Radarr']);
    assert.ok(d.querySelector('article:last-of-type [data-promoted]'));
    const root = shortcut(d);
    d.querySelector('article:last-of-type').remove();
    await h.settle();
    assert.equal(shortcut(d), root);
    assert.deepEqual(actions(root), ['Add to Radarr']);
    assert.equal(root.querySelector('strong').textContent, 'Some other movie (2023)');
    d.querySelector('article').remove();
    await h.settle();
    assert.equal(shortcut(d), undefined);
});

test('Google TVDB movie titles can be promoted without looking up a slug or claiming a match', async t => {
    let requests = 0;
    const h = setup(t, '<article><a href="https://thetvdb.com/movies/gianmarco-soresi-god-forbid"><h3>Gianmarco Soresi: God Forbid</h3></a></article>',
        'https://www.google.com/search?q=Gianmarco+Soresi+God+Forbid+site%3Athetvdb.com', {readLibrary() {requests++;}});
    await h.settle();
    assert.deepEqual(actions(shortcut(h.w.document)), ['Search Radarr']);
    assert.equal(requests, 0);
});

test('the heat melissa promotes the IMDb title even when the actor appears only in the snippet', async t => {
    const h = setup(t, result('The Heat (2013)', 'tt2404463') + '<p>With Sandra Bullock and Melissa McCarthy.</p>'
        + '<a href="https://en.wikipedia.org/wiki/The_Heat_(film)"><h3>The Heat (film)</h3></a>',
        'https://www.google.com/search?q=the+heat+melissa');
    await h.settle();
    const d = h.w.document;
    const root = shortcut(d);
    assert.ok(root);
    assert.equal(root.querySelector('strong').textContent, 'The Heat (2013)');
    assert.deepEqual(actions(root), ['Add to Radarr']);
    assert.deepEqual(actions(d), ['Radarr']);
    assert.equal(destination(root.querySelector('.mdblist-btn')), 'https://radarr.example.com/add/new?term=imdb%3Att2404463');
    d.body.insertAdjacentHTML('afterbegin', result('Another Movie (2000)', 'tt1'));
    await h.settle();
    assert.equal(shortcut(d), root);
    const picker = root.querySelector('select');
    assert.equal(picker.selectedOptions[0].textContent, 'The Heat (2013)');
    assert.equal(picker.options.length, 2);
    picker.selectedIndex = 1;
    picker.dispatchEvent(new h.w.Event('change'));
    h.w.dispatchEvent(new h.w.Event('focus'));
    await h.settle();
    assert.equal(picker.selectedOptions[0].textContent, 'Another Movie (2000)');
    assert.equal(d.querySelectorAll('[data-promoted]').length, 1);
    assert.ok(d.querySelector('article:first-of-type [data-promoted]'));
    assert.match(destination(root.querySelector('.mdblist-btn')), /tt1$/);
});

const heatQuery = 'https://www.google.com/search?q=the+heat+melissa+imdb';
const relatedSearch = (label, query = label) =>
    `<a href="/search?source=related&amp;q=${encodeURIComponent(query).replaceAll('%20', '+')}"><span>${label}</span></a>`;

test('a dated Google suggestion routes The Heat on first render without an IMDb visit', async t => {
    const stored = [], reads = [];
    let reply;
    const h = setup(t, result('The Heat (2013)', 'tt2404463') + '<p>With Melissa McCarthy.</p>'
        + relatedSearch('The Heat (2013 movie)') + relatedSearch('The Heat 1996 cast'), heatQuery, {
            getTitleType: () => undefined, rememberTitleType: (...args) => stored.push(args),
            readLibrary(type) {
                reads.push(type);
                return type === 'tv' ? new Promise(resolve => { reply = resolve; }) : { state: 'ready', rows: [] };
            }
        });
    const d = h.w.document, root = shortcut(d);
    assert.deepEqual(actions(root), ['Add to Radarr']);
    assert.deepEqual(actions(d), ['Radarr']);
    assert.match(destination(root.querySelector('.mdblist-btn')), /imdb%3Att2404463$/);
    await h.settle();
    assert.deepEqual(reads, ['movie', 'tv']);
    reply({ state: 'ready', rows: [{ imdbId: 'tt2404463', titleSlug: 'override' }] });
    await h.settle();
    assert.deepEqual(actions(root), ['✓ In Sonarr']);
    assert.deepEqual(stored, []);
    assert.deepEqual(h.timers, []);
});

test('a dated Google suggestion requires the same title, year and search destination', async t => {
    const label = 'The Heat (2013 movie)';
    const h = setup(t, result('The Heat (2013)') + result('The Heat (1996)', 'tt2') + result('The Heat', 'tt3')
        + relatedSearch('The Heat: Returns (2013 movie)') + relatedSearch('The Heat (2013 movie) cast')
        + relatedSearch(label, 'Other (2013 movie)') + relatedSearch(label).replace('/search?', 'https://example.org/search?')
        + relatedSearch('The Heat (movie)'), heatQuery);
    const d = h.w.document;
    await h.settle();
    const cards = [...d.querySelectorAll('article')];
    for (const card of cards) assert.deepEqual(actions(card), ['Radarr', 'Sonarr']);
    d.body.insertAdjacentHTML('beforeend', relatedSearch(label).replace('(2013+movie)', '%282013+movie%29'));
    await h.settle();
    assert.deepEqual(actions(cards[0]), ['Radarr']);
    for (const card of cards.slice(1)) assert.deepEqual(actions(card), ['Radarr', 'Sonarr']);
    d.body.insertAdjacentHTML('beforeend', relatedSearch('The Heat (2013 TV series)'));
    await h.settle();
    assert.deepEqual(actions(cards[0]), ['Radarr', 'Sonarr']);
});

test('late Google suggestions update the same shortcut and lose their vote when changed or removed', async t => {
    const h = setup(t, result('The Heat (2013)'), heatQuery);
    const d = h.w.document, root = shortcut(d);
    const both = ['Add to Radarr', 'Add to Sonarr'];
    await h.settle();
    assert.deepEqual(actions(root), both);
    d.body.insertAdjacentHTML('beforeend', relatedSearch('The Heat (2013 film)'));
    await h.settle();
    const a = d.querySelector('a[href^="/search"]');
    assert.deepEqual(actions(root), ['Add to Radarr']);
    a.querySelector('span').firstChild.data = 'The Heat (2013 TV series)';
    await h.settle();
    assert.deepEqual(actions(root), both);
    a.href = '/search?q=The+Heat+(2013+TV+series)';
    await h.settle();
    assert.deepEqual(actions(root), ['Add to Sonarr']);
    a.removeAttribute('href');
    await h.settle();
    assert.deepEqual(actions(root), both);
    a.href = '/search?q=The+Heat+(2013+TV+series)';
    await h.settle();
    assert.deepEqual(actions(root), ['Add to Sonarr']);
    a.remove();
    await h.settle();
    assert.equal(shortcut(d), root);
    assert.deepEqual(actions(root), both);
    const before = h.scans();
    d.body.insertAdjacentHTML('beforeend', relatedSearch('The Heat streaming'));
    await h.settle();
    assert.equal(h.scans(), before);
});

test('dated Google suggestions cannot override stronger evidence or invent a missing result', async t => {
    const suggestion = relatedSearch('The Heat (2013 movie)');
    const card = result('The Heat (2013)');
    for (const [html, expected] of [
        [card + evidence('review.example', 'The Heat - Season 2'), ['Radarr', 'Sonarr']],
        [card + '<a href="https://en.wikipedia.org/wiki/The_Heat_(2013_TV_series)">The Heat</a>', ['Sonarr']],
        [result('The Heat (TV Series 2013)'), ['Sonarr']]
    ]) {
        const h = setup(t, html + suggestion, heatQuery);
        await h.settle();
        assert.deepEqual(actions(h.w.document), expected);
    }
    const h = setup(t, suggestion, 'https://www.google.com/search?q=the+heat+2013+movie');
    await h.settle();
    assert.equal(shortcut(h.w.document), undefined);
});

test('an exact IMDb rating label helps only that ID and an exact library record overrides it', async t => {
    let complete;
    const h = setup(t, result('The Heat (2013)', 'tt2404463') + result('The Heat (2000)', 'tt2')
        + '<a href="https://imdb.com/title/tt2404463/" aria-label="The Heat (film) scored 6.6 out of 10 on IMDb.">6.6</a>',
        'https://www.google.com/search?q=the+heat+melissa',
        { readLibrary: type => type === 'tv' ? new Promise(resolve => { complete = resolve; }) : { state: 'ready', rows: [] } });
    await h.settle();
    const root = shortcut(h.w.document);
    assert.deepEqual(actions(root), ['Add to Radarr']);
    assert.deepEqual(actions(h.w.document.querySelector('article:last-of-type')), ['Radarr', 'Sonarr']);
    complete({ state: 'ready', rows: [{ imdbId: 'tt2404463', titleSlug: 'example' }] });
    await h.settle();
    assert.deepEqual(actions(root), ['✓ In Sonarr']);
});

const evidence = (host, heading, summary = '') =>
    '<article><a href="https://' + host + '/review"><h3>' + heading + '</h3></a><p>' + summary + '</p></article>';

const crowdedResults = Array.from({ length: 200 }, (_, i) => evidence(i + '.example', 'Unrelated ' + i, 'A movie review')).join('');

test('crowded Google results keep late related searches and conflicting labels in sync', async t => {
    const h = setup(t, result('The Heat (2013)', 'tt2404463') + crowdedResults
        + relatedSearch('The Heat (2013 movie)'), heatQuery);
    const d = h.w.document, root = shortcut(d);
    await h.settle();
    assert.deepEqual(actions(root), ['Add to Radarr']);
    assert.deepEqual(actions(d), ['Radarr']);
    assert.match(destination(root.querySelector('.mdblist-btn')), /imdb%3Att2404463$/);
    const suggestion = d.querySelector('a[href^="/search"]');
    suggestion.remove();
    await h.settle();
    assert.deepEqual(actions(root), ['Add to Radarr', 'Add to Sonarr']);
    d.body.insertAdjacentHTML('beforeend', relatedSearch('The Heat (2013 TV series)'));
    await h.settle();
    assert.deepEqual(actions(root), ['Add to Sonarr']);
    d.body.append(suggestion);
    await h.settle();
    assert.equal(shortcut(d), root);
    assert.deepEqual(actions(d), ['Radarr', 'Sonarr']);
    assert.deepEqual(actions(root), ['Add to Radarr', 'Add to Sonarr']);
    assert.deepEqual(h.timers, []);
});

test('crowded Google results do not hide stronger title labels or title-only matches', async t => {
    const link = '<a href="https://en.wikipedia.org/wiki/The_Heat_(2013_film)">The Heat</a>';
    const h = setup(t, result('The Heat (2013)') + relatedSearch('The Heat (2013 TV series)')
        + crowdedResults + link, heatQuery);
    await h.settle();
    assert.deepEqual(actions(shortcut(h.w.document)), ['Add to Radarr']);
    const titleOnly = setup(t, crowdedResults + link, 'https://www.google.com/search?q=the+heat+2013+movie');
    await titleOnly.settle();
    assert.deepEqual(actions(shortcut(titleOnly.w.document)), ['Search Radarr']);
});

test('Google suggestions and provider labels do not compete with review excerpts', async t => {
    const noise = Array.from({ length: 60 }, (_, i) =>
        relatedSearch('Unrelated ' + i + ' (examples)') + `<a href="https://en.wikipedia.org/wiki/Page_${i}">Page</a>`).join('');
    const h = setup(t, noise + result('The Heat (2013)') + relatedSearch('The Heat (2013 film)')
        + result('A Show (2024)', 'tt2') + evidence('a.example', 'A Show - Season 1')
        + evidence('b.example', 'A Show - Season 2'), heatQuery);
    await h.settle();
    assert.deepEqual(actions(h.w.document), ['Radarr', 'Sonarr']);
});

test('an IMDb rating below crowded results only affects its own ID, including after a URL change', async t => {
    const h = setup(t, result('The Heat (2013)', 'tt11') + result('The Heat (1996)', 'tt12') + crowdedResults
        + '<aside><a href="https://imdb.com/title/tt11/" aria-label="The Heat (film)">6.6</a></aside>', heatQuery);
    const d = h.w.document;
    await h.settle();
    const [first, second] = d.querySelectorAll('article');
    assert.deepEqual(actions(first), ['Radarr']);
    assert.deepEqual(actions(second), ['Radarr', 'Sonarr']);
    d.querySelector('aside a').href = 'https://imdb.com/title/tt12/';
    await h.settle();
    assert.deepEqual(actions(first), ['Radarr', 'Sonarr']);
    assert.deepEqual(actions(second), ['Radarr']);
});

for (const [first, second, expected] of [
    ['The Heat - movie review', 'A comedy film.', 'Radarr'],
    ['The Heat - Season 1', 'Catch up on episodes.', 'Sonarr']
]) test('two independent results for the same title narrow to ' + expected + ' without extra lookups', async t => {
    const reads = [];
    const h = setup(t, result('The Heat (2013)') + evidence('a.example', first)
        + evidence('www.a.example', first) + evidence('wrong.example', 'The Heat (1995)', second)
        + evidence('irrelevant.example', 'The Other Film', 'Films, films, films, episodes and seasons.'),
        'https://www.google.com/search?q=the+heat+melissa', {
            readLibrary: async type => { reads.push(type); return { state: 'ready', rows: [] }; }
        });
    await h.settle();
    const d = h.w.document;
    const root = shortcut(d);
    assert.deepEqual(actions(root), ['Add to Radarr', 'Add to Sonarr']);
    d.body.insertAdjacentHTML('beforeend', evidence('b.example', 'The Heat (2013)', second));
    await h.settle();
    assert.deepEqual(actions(root), ['Add to ' + expected]);
    assert.deepEqual(actions(d), [expected]);
    assert.deepEqual(reads, ['movie', 'tv']);
    d.querySelector('article:last-of-type').remove();
    await h.settle();
    assert.deepEqual(actions(root), ['Add to Radarr', 'Add to Sonarr']);
});

test('review headings retain subtitles after a colon but still recognize review labels', t => {
    const reviews = evidence('a.example', 'Alien: Earth - Season 1') + evidence('b.example', 'Alien: Earth - Episodes');
    const movie = setup(t, result('Alien (1979) - IMDb') + reviews, google).w.document;
    assert.deepEqual(actions(movie), ['Radarr', 'Sonarr']);
    const series = setup(t, result('Alien: Earth') + reviews, google).w.document;
    assert.deepEqual(actions(series), ['Sonarr']);
    const film = setup(t, result('Alien') + evidence('a.example', 'Alien: Film Review')
        + evidence('b.example', 'Alien: Movie Review'), google).w.document;
    assert.deepEqual(actions(film), ['Radarr']);
});

test('Google review sites need compatible release years and keep numeric titles intact', t => {
    const html = result('Star Trek - IMDb') + evidence('a.example', 'Star Trek (1979) - Film review');
    for (const [suffix, expected] of [[' (2009)', ['Radarr', 'Sonarr']], [' (1979)', ['Radarr']], ['', ['Radarr']]]) {
        const d = setup(t, html + evidence('b.example', 'Star Trek' + suffix + ' - Movie review'), google).w.document;
        assert.deepEqual(actions(d), expected, suffix);
    }
    const numeric = result('1917 (2019)') + evidence('a.example', '1917 (2019) - Movie review')
        + evidence('b.example', '1917 - Film review');
    assert.deepEqual(actions(setup(t, numeric, google).w.document), ['Radarr']);
});

test('conflicting hints keep both services and unrelated updates never rescan results', async t => {
    const h = setup(t, result('The Heat (2013)') + evidence('a.example', 'The Heat - Movie')
        + evidence('b.example', 'The Heat - Film') + evidence('c.example', 'The Heat - Season 2')
        + '<div id="clock">0</div>', 'https://www.google.com/search?q=the+heat+melissa');
    await h.settle();
    const d = h.w.document;
    assert.deepEqual(actions(shortcut(d)), ['Add to Radarr', 'Add to Sonarr']);
    const before = h.scans();
    for (let i = 0; i < 100; i++) d.getElementById('clock').textContent = 'movie ' + i;
    await h.settle();
    assert.equal(h.scans(), before);
    assert.deepEqual(h.timers, []);
});

test('one capped Google evidence scan is shared across ambiguous results, focus and library updates', async t => {
    const h = setup(t, '', 'https://www.google.com/search?q=the+heat+melissa');
    await h.settle();
    const d = h.w.document;
    const query = d.querySelectorAll.bind(d);
    let hintScans = 0, excerpts = 0, suggestionReads = 0;
    d.querySelectorAll = selector => {
        if (selector.includes('wikipedia.org/wiki/')) hintScans++;
        return query(selector);
    };
    d.body.innerHTML = crowdedResults + Array.from({ length: 10 }, (_, i) => result('Example ' + i, 'tt' + i)).join('')
        + Array.from({ length: 100 }, (_, i) => relatedSearch('Unrelated ' + i + ' (examples)')).join('')
        + relatedSearch('The Heat (2013 movie)');
    for (const a of d.querySelectorAll('a[href^="/search"]')) {
        const label = a.textContent;
        Object.defineProperty(a, 'textContent', { get() { suggestionReads++; return label; } });
    }
    for (const p of d.querySelectorAll('p')) {
        Object.defineProperty(p, 'textContent', { get() { excerpts++; return 'Movie review'; } });
    }
    await h.settle();
    h.w.dispatchEvent(new h.w.Event('focus'));
    h.w[Symbol.for('shared.imdb.radarr.sonarr.instance')].refreshLibraryStatus();
    await h.settle();
    assert.equal(hintScans, 1);
    assert.equal(excerpts, 40);
    assert.equal(suggestionReads, 1);
    assert.equal(shortcut(d).querySelector('select').options.length, 10);
});

test('a clear series needs no extra evidence scan and late snippets update ambiguous titles', async t => {
    const h = setup(t, '', 'https://www.google.com/search?q=example');
    const d = h.w.document;
    const query = d.querySelectorAll.bind(d);
    let scans = 0;
    d.querySelectorAll = selector => {
        if (selector.includes('wikipedia.org/wiki/')) scans++;
        return query(selector);
    };
    d.body.innerHTML = '<article><a href="https://imdb.com/title/tt1/"><h3>Example</h3></a><span>2 seasons</span></article>';
    await h.settle();
    assert.deepEqual(actions(shortcut(d)), ['Add to Sonarr']);
    assert.equal(scans, 0);
    d.body.innerHTML = result('Example') + evidence('a.example', 'Example', 'Watch every episode')
        + evidence('b.example', 'Example', '');
    await h.settle();
    assert.deepEqual(actions(shortcut(d)), ['Add to Radarr', 'Add to Sonarr']);
    d.querySelector('article:last-of-type p').textContent = 'Season 1';
    await h.settle();
    assert.deepEqual(actions(shortcut(d)), ['Add to Sonarr']);
});

test('Google inline controls always supply a shortcut, regardless of search words, years or search mode', async t => {
    for (const query of ['unrelated', 'arrival+2025', 'arrival&udm=2', 'movie', 'site%3Aimdb.com', '']) {
        const h = setup(t, result('Arrival (2016)'), 'https://www.google.com/search?q=' + query);
        await h.settle();
        assert.ok(shortcut(h.w.document), query);
        assert.equal(h.w.document.querySelectorAll('[data-promoted]').length, 1);
    }
    for (const url of ['https://example.com/search?q=arrival', 'https://mail.google.com/mail/']) {
        const other = setup(t, result('Arrival (2016)'), url);
        await other.settle();
        assert.equal(shortcut(other.w.document), undefined);
        assert.equal(other.w.document.querySelector('[data-promoted]'), null);
    }
});

test('an IMDb citation without a title gets a provider label until Google supplies a real heading', async t => {
    const h = setup(t, '<section><h3>AI Overview</h3><a href="https://imdb.com/title/tt123/">IMDb</a></section>', google);
    await h.settle();
    const d = h.w.document;
    const root = shortcut(d);
    assert.equal(root.querySelector('strong').textContent, 'IMDb · tt123');
    d.body.insertAdjacentHTML('beforeend', result('Arrival (2016)', 'tt123'));
    await h.settle();
    assert.equal(shortcut(d), root);
    assert.equal(root.querySelector('strong').textContent, 'Arrival (2016)');
    assert.equal(d.querySelectorAll('[data-promoted]').length, 1);
});

test('late TMDB and TVDB controls both reach the picker even with an unrelated search', async t => {
    const h = setup(t, '', 'https://www.google.com/search?q=cast');
    await h.settle();
    const d = h.w.document;
    assert.equal(shortcut(d), undefined);
    d.body.insertAdjacentHTML('beforeend', '<article><a href="https://themoviedb.org/movie/77"><h3>Movie A</h3></a></article>'
        + '<article><a href="https://thetvdb.com/series/123"><h3>Series B</h3></a></article>');
    await h.settle();
    const root = shortcut(d);
    const picker = root.querySelector('select');
    assert.deepEqual(actions(root), ['Add to Radarr']);
    assert.equal(picker.options.length, 2);
    picker.selectedIndex = 1;
    picker.dispatchEvent(new h.w.Event('change'));
    assert.deepEqual(actions(root), ['Add to Sonarr']);
    assert.equal(destination(root.querySelector('.mdblist-btn')), 'https://sonarr.example.com/add/new?term=tvdb%3A123');
});

test('an explicit Google movie query can narrow ambiguous IMDb results until a library ID proves otherwise', async t => {
    let complete;
    const h = setup(t, result('God Forbid (2022)', 'tt77'), 'https://www.google.com/search?q=God+Forbid+movie',
        { readLibrary: type => type === 'tv' ? new Promise(resolve => { complete = resolve; }) : { state:'ready', rows:[] } });
    await h.settle();
    const root = shortcut(h.w.document);
    assert.deepEqual(actions(root), ['Add to Radarr']);
    assert.deepEqual(actions(h.w.document), ['Radarr']);
    complete({ state:'ready', rows:[{ imdbId:'tt77', titleSlug:'series' }] });
    await h.settle();
    assert.equal(shortcut(h.w.document), root);
    assert.deepEqual(actions(root), ['✓ In Sonarr']);
    assert.deepEqual(actions(h.w.document), ['✓ In Sonarr']);
});

test('Google matches reordered title and performer words against a single complete heading', async t => {
    const h = setup(t, result('God Forbid (2022)', 'tt11') + result('Gianmarco Soresi: God Forbid (2026)', 'tt22'),
        'https://www.google.com/search?q=god+forbid+gianmarco', {
            readLibrary: async type => ({ state: 'ready', rows: type === 'movie'
                ? [{ imdbId: 'tt22', titleSlug: 'gianmarco-soresi-god-forbid' }] : [] })
        });
    await h.settle();
    const d = h.w.document;
    const root = shortcut(d);
    assert.ok(root, 'the reordered search needs a shortcut');
    assert.equal(root.querySelector('strong').textContent, 'Gianmarco Soresi: God Forbid (2026)');
    assert.deepEqual(actions(root), ['✓ In Radarr']);
    assert.equal(d.querySelectorAll('[data-promoted]').length, 1);
    assert.ok(d.querySelector('article:last-of-type [data-promoted]'));
    assert.equal(destination(root.querySelector('.mdblist-btn')), 'https://radarr.example.com/movie/gianmarco-soresi-god-forbid');
    for (const q of ['god+forbid+gian', 'god+forbid+gianmarco+2022', 'god+forbid+gianmarco+trailer', 'god+god+gianmarco']) {
        h.w.history.replaceState({}, '', '/search?q=' + q);
        await h.settle();
        assert.equal(shortcut(d).querySelector('select').options.length, 2, q);
        assert.equal(d.querySelectorAll('[data-promoted]').length, 1);
    }
});

test('Google keeps exact titles ahead of reordered partial matches, including after a heading changes', async t => {
    const h = setup(t, result('City of God (2002)', 'tt1') + result('God City (2012)', 'tt2'),
        'https://www.google.com/search?q=god+city');
    await h.settle();
    const d = h.w.document;
    assert.equal(shortcut(d).querySelector('strong').textContent, 'God City (2012)');
    d.querySelector('article:last-of-type h3').textContent = 'City Limits';
    await h.settle();
    assert.equal(shortcut(d).querySelector('strong').textContent, 'City of God (2002)');
});

test('Neuromancer TV searches use a matching title page when Google omits IMDb, then upgrade to the exact Sonarr record', async t => {
    const requests = [];
    const h = setup(t, '<a href="https://en.wikipedia.org/wiki/Neuromancer_(TV_series)"><h3>Neuromancer (TV series)</h3></a>',
        'https://www.google.com/search?q=neuromancer+tv', { readLibrary: async type => {
            requests.push(type);
            return { state: 'ready', rows: [{ imdbId: 'tt31512174', titleSlug: 'neuromancer' }] };
        } });
    await h.settle();
    const d = h.w.document;
    const root = shortcut(d);
    assert.ok(root, 'offer a title search even without a provider ID');
    assert.deepEqual(actions(root), ['Search Sonarr']);
    assert.equal(root.querySelector('strong').textContent, 'Neuromancer');
    assert.equal(d.querySelector('.mdblist-link-wrap'), null);
    assert.deepEqual(requests, []);
    assert.equal(destination(root.querySelector('.mdblist-btn')), 'https://sonarr.example.com/add/new?term=Neuromancer');

    d.body.insertAdjacentHTML('beforeend', result('Neuromancer (TV Series 2027– )', 'tt31512174'));
    await h.settle();
    assert.equal(shortcut(d), root);
    assert.deepEqual(actions(root), ['✓ In Sonarr']);
    assert.deepEqual(requests, ['tv']);
    assert.equal(destination(root.querySelector('.mdblist-btn')), 'https://sonarr.example.com/series/neuromancer');
    d.querySelector('article').remove();
    await h.settle();
    assert.deepEqual(actions(root), ['Search Sonarr']);
    d.querySelector('a').remove();
    await h.settle();
    assert.equal(shortcut(d), undefined);
});

test('a late Apple TV show link can support a Google shortcut but cannot create a green check or survive a new query', async t => {
    const h = setup(t, '', 'https://www.google.com/search?q=neuromancer+tv+show');
    const d = h.w.document;
    await h.settle();
    assert.equal(shortcut(d), undefined);
    d.body.insertAdjacentHTML('beforeend', '<a href="https://tv.apple.com/us/show/neuromancer/umc.cmc.123"><h3>Watch Neuromancer</h3></a>');
    await h.settle();
    assert.deepEqual(actions(shortcut(d)), ['Search Sonarr']);
    assert.equal(shortcut(d).querySelector('strong').textContent, 'Neuromancer');
    h.w.history.replaceState({}, '', '/search?q=another+tv+show');
    await h.settle();
    assert.equal(shortcut(d), undefined);
});

test('title-only fallback handles a film link added by href and respects dismissal', async t => {
    const h = setup(t, '<a>Arrival</a>', 'https://www.google.com/search?q=arrival+movie');
    const d = h.w.document;
    const a = d.querySelector('a');
    a.href = 'https://en.wikipedia.org/wiki/Arrival_(2016_film)';
    await h.settle();
    assert.deepEqual(actions(shortcut(d)), ['Search Radarr']);
    assert.equal(destination(shortcut(d).querySelector('.mdblist-btn')), 'https://radarr.example.com/add/new?term=Arrival');
    a.href = 'https://example.com/';
    await h.settle();
    assert.equal(shortcut(d), undefined);
    a.href = 'https://tv.apple.com/us/movie/arrival/umc.cmc.abc';
    await h.settle();
    shortcut(d).querySelector('[aria-label="Dismiss title search"]').click();
    d.body.insertAdjacentHTML('beforeend', result('Arrival (2016)'));
    await h.settle();
    assert.equal(shortcut(d), undefined);
    assert.ok(d.querySelector('.mdblist-link-wrap:not([data-promoted])'));
});

for (const [query, page, title, year, service] of [
    ['arrival+2016+movie', 'Arrival_(2016_film)', 'Arrival', '2016', 'Radarr'],
    ['shogun+tv+(2024)', 'Sh%C5%8Dgun_(2024_TV_series)', 'Shōgun', '2024', 'Sonarr'],
    ['2019+film+1917', '1917_(2019_film)', '1917', '2019', 'Radarr'],
    ['1917+2019+movie', '1917_(2019_film)', '1917', '2019', 'Radarr']
]) {
    test(`title-only year matching for ${query} preserves the title and never claims a library hit`, async t => {
        let requests = 0;
        const h = setup(t, `<a href="https://en.wikipedia.org/wiki/${page}">Wikipedia</a>`,
            'https://www.google.com/search?q=' + query, { readLibrary: async () => { requests++; } });
        await h.settle();
        const root = shortcut(h.w.document);
        assert.ok(root, 'a typed link confirms the release year');
        assert.equal(root.querySelector('strong').textContent, `${title} (${year})`);
        assert.deepEqual(actions(root), ['Search ' + service]);
        const opened = new URL(destination(root.querySelector('.mdblist-btn')));
        assert.equal(opened.hostname, service.toLowerCase() + '.example.com');
        assert.equal(opened.searchParams.get('term'), title);
        assert.equal(requests, 0);
    });
}

test('a year-qualified search ignores other releases, unconfirmed years and partial matches', async t => {
    const h = setup(t, '<a href="https://en.wikipedia.org/wiki/Dune_(1984_film)">Dune</a>'
        + '<a href="https://en.wikipedia.org/wiki/Dune_(2021_TV_series)">Dune</a>'
        + '<a href="https://tv.apple.com/us/movie/dune/umc.cmc.abc">Dune</a>'
        + '<a href="https://en.wikipedia.org/wiki/Dune_Part_Two_(2021_film)">Dune Part Two</a>',
        'https://www.google.com/search?q=dune+2021+film');
    const d = h.w.document;
    await h.settle();
    assert.equal(shortcut(d), undefined);
    d.body.insertAdjacentHTML('beforeend', '<a href="https://en.wikipedia.org/wiki/Dune_(2021_film)">Dune</a>');
    await h.settle();
    assert.equal(shortcut(d)?.querySelector('strong').textContent, 'Dune (2021)');
    h.w.history.replaceState({}, '', '/search?q=dune+movie+1984');
    await h.settle();
    assert.equal(shortcut(d)?.querySelector('strong').textContent, 'Dune (1984)');
    h.w.history.replaceState({}, '', '/search?q=dune+2021+1984+film');
    await h.settle();
    assert.equal(shortcut(d), undefined);
});

test('an Apple TV heading can confirm the year only when it matches the movie slug', async t => {
    const h = setup(t, '<a href="https://tv.apple.com/us/movie/dune/umc.cmc.abc"><h3>Watch Dune (1984) - Apple TV</h3></a>',
        'https://www.google.com/search?q=dune+2021+film');
    const d = h.w.document;
    await h.settle();
    assert.equal(shortcut(d), undefined);
    d.querySelector('h3').textContent = 'Watch Another Film (2021) - Apple TV';
    await h.settle();
    assert.equal(shortcut(d), undefined);
    d.querySelector('h3').textContent = 'Watch Dune (2021) - Apple TV';
    await h.settle();
    assert.equal(shortcut(d)?.querySelector('strong').textContent, 'Dune (2021)');
});

test('plain Apple TV text gains and loses a year-qualified movie shortcut without a new URL', async t => {
    const h = setup(t, '<a href="https://tv.apple.com/us/movie/dune/umc.cmc.abc">Watch Dune (1984) - Apple TV</a>',
        'https://www.google.com/search?q=dune+2021+film');
    const d = h.w.document, link = d.querySelector('a');
    await h.settle();
    assert.equal(shortcut(d), undefined);
    link.firstChild.data = 'Watch Dune (2021) - Apple TV';
    await h.settle();
    assert.equal(shortcut(d)?.querySelector('strong').textContent, 'Dune (2021)');
    assert.deepEqual(actions(shortcut(d)), ['Search Radarr']);
    assert.equal(destination(shortcut(d).querySelector('.mdblist-btn')), 'https://radarr.example.com/add/new?term=Dune');
    link.textContent = 'Dune (1984)';
    await h.settle();
    assert.equal(shortcut(d), undefined);
    link.textContent = 'Another Film (2021)';
    await h.settle();
    assert.equal(shortcut(d), undefined);
    link.textContent = 'Dune (2021)';
    await h.settle();
    assert.deepEqual(actions(shortcut(d)), ['Search Radarr']);
    link.firstChild.data = 'Dune';
    await h.settle();
    assert.equal(shortcut(d), undefined);
});

test('nested Apple TV text changes move the series hint between same-name IMDb releases', async t => {
    const h = setup(t, result('The Bridge (2011)', 'tt11') + result('The Bridge (2021)', 'tt21')
        + '<a href="https://tv.apple.com/us/show/the-bridge/umc.cmc.123">The Bridge (<span>2011</span>)</a>',
        'https://www.google.com/search?q=the+bridge+2011');
    const d = h.w.document, root = shortcut(d);
    const [first, second] = d.querySelectorAll('article');
    await h.settle();
    assert.deepEqual(actions(first), ['Sonarr']);
    assert.deepEqual(actions(second), ['Radarr', 'Sonarr']);
    const year = d.querySelector('a span');
    year.firstChild.data = '2021';
    await h.settle();
    assert.deepEqual(actions(first), ['Radarr', 'Sonarr']);
    assert.deepEqual(actions(second), ['Sonarr']);
    assert.deepEqual(actions(root), ['Add to Radarr', 'Add to Sonarr']);
    year.textContent = '2011';
    await h.settle();
    assert.equal(shortcut(d), root);
    assert.deepEqual(actions(root), ['Add to Sonarr']);
    assert.match(destination(root.querySelector('.mdblist-btn')), /tt11$/);
    assert.deepEqual(actions(second), ['Radarr', 'Sonarr']);
});

test('Apple TV label edits are batched and unrelated text does not rescan Google', async t => {
    const h = setup(t, '<a href="https://tv.apple.com/show/echo/umc.cmc.abc">Echo (2024)</a>'
        + '<a href="https://tv.apple.com/us/sports">Score</a><a href="https://example.org/">Clock</a>'
        + '<a href="https://example.org/?url=https://tv.apple.com/show/echo/umc.cmc.abc">Redirect</a>',
        'https://www.google.com/search?q=echo+2024+series');
    const d = h.w.document, [title, ...other] = d.querySelectorAll('a');
    await h.settle();
    assert.deepEqual(actions(shortcut(d)), ['Search Sonarr']);
    const before = h.scans();
    for (const link of other) link.textContent = 'Echo (2025)';
    await h.settle();
    assert.equal(h.scans(), before);
    let scans = 0;
    const query = d.querySelectorAll.bind(d);
    d.querySelectorAll = selector => {
        if (selector.includes('tv.apple.com/')) scans++;
        return query(selector);
    };
    title.textContent = 'Echo';
    title.textContent = 'Echo (2025)';
    await h.settle();
    assert.equal(shortcut(d), undefined);
    assert.equal(scans, 1);
    assert.deepEqual(h.timers, []);
});

test('a four-digit title alone remains a title when a release year is available', async t => {
    const h = setup(t, '<a href="https://en.wikipedia.org/wiki/1917_(2019_film)">1917</a>',
        'https://www.google.com/search?q=1917+film');
    await h.settle();
    assert.equal(shortcut(h.w.document)?.querySelector('strong').textContent, '1917');
});

test('numeric TV titles are search terms, never library IDs', async t => {
    let requests = 0;
    const h = setup(t, '<a href="https://en.wikipedia.org/wiki/24_(TV_series)">24</a>',
        'https://www.google.com/search?q=24+tv', { readLibrary: async () => { requests++; } });
    await h.settle();
    assert.deepEqual(actions(shortcut(h.w.document)), ['Search Sonarr']);
    assert.equal(requests, 0);
});

test('title-only fallback requires an explicit type and an exact, independent matching source', async t => {
    for (const [q, link] of [
        ['neuromancer+tv', 'https://en.wikipedia.org/wiki/Neuromancer'],
        ['neuromancer+tv', 'https://en.wikipedia.org/wiki/Neuromancer_(film)'],
        ['neuromancer+tv', 'https://example.org/?url=https://tv.apple.com/us/show/neuromancer/umc.cmc.123'],
        ['neuromancer+tv', 'https://tv.apple.com/us/show/neuromancer-aftershow/umc.cmc.321'],
        ['neuromancer', 'https://en.wikipedia.org/wiki/Neuromancer_(TV_series)'],
        ['neuromancer+tv&udm=2', 'https://en.wikipedia.org/wiki/Neuromancer_(TV_series)']
    ]) {
        const h = setup(t, '<a href="' + link + '"><h3>Neuromancer</h3></a>', 'https://www.google.com/search?q=' + q);
        await h.settle();
        assert.equal(shortcut(h.w.document), undefined, link);
    }
});

test('Google revises evidence when a snippet arrives, changes inside markup or is removed', async t => {
    const h = setup(t, result('Example (2024)') + evidence('a.example', 'Example', 'Film')
        + '<article id="late"><a href="https://b.example/review"><h3>Example</h3></a></article>', google);
    const d = h.w.document;
    await h.settle();
    const root = shortcut(d);
    const both = ['Add to Radarr', 'Add to Sonarr'];
    assert.deepEqual(actions(root), both);
    d.querySelector('#late').insertAdjacentHTML('beforeend', '<p><b>Film</b></p>');
    await h.settle();
    assert.deepEqual(actions(root), ['Add to Radarr']);
    d.querySelector('#late b').firstChild.data = 'Season 1';
    await h.settle();
    assert.deepEqual(actions(root), both);
    d.querySelector('#late b').textContent = 'Film';
    await h.settle();
    assert.deepEqual(actions(root), ['Add to Radarr']);
    d.querySelector('#late p').remove();
    await h.settle();
    assert.deepEqual(actions(root), both);
});

test('Google stops counting two review links when they change to the same site', async t => {
    const h = setup(t, result('Example') + evidence('a.example', 'Example - Movie')
        + evidence('b.example', 'Example - Film'), google);
    const d = h.w.document;
    await h.settle();
    assert.deepEqual(actions(shortcut(d)), ['Add to Radarr']);
    d.querySelector('article:last-child a').href = 'https://a.example/other';
    await h.settle();
    assert.deepEqual(actions(shortcut(d)), ['Add to Radarr', 'Add to Sonarr']);
});

test('a removed or restored review heading updates Google classification', async t => {
    const h = setup(t, result('Example') + evidence('a.example', 'Example - Movie')
        + evidence('b.example', 'Example - Film'), google);
    await h.settle();
    const d = h.w.document, link = d.querySelector('article:last-child a'), heading = link.querySelector('h3');
    assert.deepEqual(actions(d), ['Radarr']);
    heading.remove();
    await h.settle();
    assert.deepEqual(actions(d), ['Radarr', 'Sonarr']);
    link.append(heading);
    await h.settle();
    assert.deepEqual(actions(d), ['Radarr']);
    link.innerHTML = '<span>Example - Film</span>';
    await h.settle();
    assert.deepEqual(actions(d), ['Radarr', 'Sonarr']);
    link.firstChild.setAttribute('role', 'heading');
    await h.settle();
    assert.deepEqual(actions(d), ['Radarr']);
    link.firstChild.removeAttribute('role');
    await h.settle();
    assert.deepEqual(actions(d), ['Radarr', 'Sonarr']);
});

test('a retargeted Google rating no longer classifies its former IMDb result', async t => {
    const h = setup(t, result('Example') + '<aside><a href="https://imdb.com/title/tt77/" '
        + 'aria-label="Example (film)">6.0</a></aside>', google);
    const d = h.w.document;
    await h.settle();
    assert.deepEqual(actions(d), ['Radarr']);
    d.querySelector('aside a').href = 'https://example.org/';
    await h.settle();
    assert.deepEqual(actions(d), ['Radarr', 'Sonarr']);
});

test('a Google shortcut removed by the host is restored without changing the inline owner', async t => {
    const h = setup(t, result('Example (TV Series)'), google);
    const d = h.w.document;
    await h.settle();
    const owner = d.querySelector('[data-promoted]');
    shortcut(d).host.remove();
    await h.settle();
    assert.equal(d.querySelector('[data-promoted]'), owner);
    assert.deepEqual(actions(shortcut(d)), ['Add to Sonarr']);
    shortcut(d).querySelector('.search-title button').click();
    await h.settle();
    assert.equal(shortcut(d), undefined);
    assert.ok(!owner.hasAttribute('data-promoted'));
});

test('an in-place Google result update neither scans every control nor exposes tracking parameters', async t => {
    const h = setup(t, result('Example').replace('tt77/', 'tt77/?ref_=private-tracking'), google);
    await h.settle();
    const d = h.w.document;
    const before = h.scans();
    d.querySelector('h3').firstChild.data = 'Example (Movie)';
    await h.settle();
    assert.equal(h.scans(), before);
    assert.ok(!d.querySelector('.mdblist-link-wrap').outerHTML.includes('private-tracking'));
    assert.deepEqual(actions(shortcut(d)), ['Add to Radarr']);
});

test('a numbered title plus its release year outranks a different title containing just the year', async t => {
    const h = setup(t, result('2019 (1917)', 'tt1') + result('1917 (2019)', 'tt2'),
        'https://www.google.com/search?q=1917+2019+film');
    await h.settle();
    assert.equal(shortcut(h.w.document).querySelector('strong').textContent, '1917 (2019)');
});

test('retargeting a Google card restores the other copy of the old title', async t => {
    const h = setup(t, result('First (TV Series)', 'tt11') + result('First (TV Series)', 'tt11'), google);
    const d = h.w.document;
    await h.settle();
    assert.equal(d.querySelectorAll('.mdblist-link-wrap').length, 1);
    d.querySelector('a').href = 'https://imdb.com/title/tt22/';
    await h.settle();
    assert.equal(d.querySelectorAll('.mdblist-link-wrap').length, 2);
    assert.equal(shortcut(d).querySelector('select').options.length, 2);
});

test('a confirmed library match that expires no longer overrides an explicit title label', async t => {
    let present = true;
    const h = setup(t, result('First (TV Series)', 'tt11') + result('Second (Movie)', 'tt22'), google,
        { readLibrary: async type => ({ state: 'ready', at: present ? 0 : Date.now(),
            rows: type === 'movie' && present ? [{ imdbId: 'tt11', titleSlug: 'first' }] : [] }) });
    const d = h.w.document;
    await h.settle();
    assert.deepEqual(actions(d.querySelector('article')), ['✓ In Radarr']);
    // Only the TV-labelled result remains. Its Radarr hit still needs renewal.
    d.querySelectorAll('article')[1].remove();
    present = false;
    h.w.dispatchEvent(new h.w.Event('focus'));
    await h.settle();
    assert.deepEqual(actions(d.querySelector('article')), ['Sonarr']);
});

test('the Google options dialog follows the correct title when the title-only result changes', async t => {
    const h = setup(t, '<a href="https://en.wikipedia.org/wiki/Arrival_(2016_film)">Arrival</a>'
        + '<a href="https://en.wikipedia.org/wiki/Dune_(2021_film)">Dune</a>',
        'https://www.google.com/search?q=arrival+movie');
    const d = h.w.document;
    await h.settle();
    const dialog = openDetails(h.w, shortcut(d).querySelector('.imdb-rs-more'));
    assert.equal(dialog.open, true);
    h.w.history.replaceState({}, '', '/search?q=dune+movie');
    await h.settle();
    assert.equal(dialog.open, false);
    assert.equal(shortcut(d).querySelector('strong').textContent, 'Dune');
});

test('removing the JSON-LD type from a script discards a stale parent series', async t => {
    const h = setup(t, '<script type="application/ld+json">{"@type":"TVEpisode","partOfSeries":{"url":"/title/tt99/"}}</script>',
        'https://www.imdb.com/title/tt44/');
    await h.settle();
    const d = h.w.document;
    assert.equal(providerButton(d).textContent, 'Add to Sonarr');
    d.querySelector('script').type = 'application/json';
    await h.settle();
    assert.match(destination(providerButton(d)), /tt44$/);
});
