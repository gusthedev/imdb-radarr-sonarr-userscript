const assert = require('node:assert/strict');
const test = require('node:test');
const { source, setup, actions, providerButton, destination } = require('../test-support/dom.cjs');

const catalog = 'https://catalog.example.org/';
const google = 'https://www.google.com/search?q=movies';
const imdb = 'https://www.imdb.com/title/tt1234567/';
const search = (app, term) => 'https://' + app.toLowerCase() + '.example.com/add/new?term=' + encodeURIComponent(term);

test('provider pages allow IMDb, isolate styles and keep large touch targets', t => {
    assert.doesNotMatch(source, /^\/\/\s*@exclude\s+\*:\/\/\*?\.?imdb\.com\//m);
    const { document } = setup(t, '', imdb).w;
    const root = providerButton(document).getRootNode();
    assert.equal(root.host.parentElement, document.documentElement);
    const css = root.querySelector('style').textContent;
    assert.match(css, /pointer: coarse/);
    assert.match(css, /min-height: 44px !important/);
});

test('inline hover avoids Safari filter compositing', t => {
    const { document } = setup(t, '<a href="' + imdb + '">IMDb</a>', catalog).w;
    const css = document.getElementById('mdblist-userscript-styles').textContent;
    assert.doesNotMatch(css, /\.mdblist-btn:hover[^}]*(brightness|box-shadow)/);
    assert.match(css, /\.mdblist-btn:hover[^}]*-webkit-filter: none !important/);
    assert.match(css, /\.mdblist-btn:hover[^}]*visibility: visible !important/);
});

const godForbid = 'Gianmarco Soresi: God Forbid';
const titles = [
    ['www.imdb.com/title/tt0137523/', 'Fight Club', 'Radarr', 'imdb:tt0137523', 'Movie'],
    ['www.imdb.com/title/tt0903747/', 'Breaking Bad', 'Sonarr', 'imdb:tt0903747', 'TVSeries'],
    ['www.themoviedb.org/movie/550-fight-club', 'Fight Club', 'Radarr', 'tmdb:550'],
    ['www.themoviedb.org/pt-BR/tv/1396-breaking-bad/', 'Breaking Bad', 'Sonarr', 'tmdb:1396'],
    ['thetvdb.com/series/the-lowdown', 'The Lowdown', 'Sonarr', 'The Lowdown'],
    ['thetvdb.com/series/450085', '', 'Sonarr', 'tvdb:450085'],
    ['thetvdb.com/?tab=series&id=450085', '', 'Sonarr', 'tvdb:450085'],
    ['thetvdb.com/index.php?TAB=SERIES&seriesid=81189', '', 'Sonarr', 'tvdb:81189'],
    ['thetvdb.com/movies/gianmarco-soresi-god-forbid', godForbid + ' - TheTVDB.com', 'Radarr', godForbid],
    ['thetvdb.com/pt-BR/movies/gianmarco-soresi-god-forbid', 'TheTVDB.com', 'Radarr', 'gianmarco soresi god forbid'],
    ['www.thetvdb.com/movies/377642/', godForbid, 'Radarr', godForbid],
    ['thetvdb.com/movies/1917', '1917', 'Radarr', '1917']
];
for (const [path, title, app, term, schema] of titles) {
    test(path + ' opens the correct search from the provider page and external links', async t => {
        const url = 'https://' + path;
        const html = '<h1>' + title + '</h1><a href="' + imdb + '">Related</a>'
            + (schema ? '<script type="application/ld+json">{"@type":"' + schema + '"}</script>' : '');
        const h = setup(t, html, url);
        await h.settle();
        const doc = h.w.document;
        const button = providerButton(doc);
        assert.equal(doc.querySelectorAll('#imdb-rs-page-control').length, 1);
        assert.equal(doc.querySelectorAll('.mdblist-link-wrap, #mdblist-userscript-styles').length, 0);
        assert.deepEqual(h.timers, []);
        assert.equal(button.textContent, (/^(imdb|tmdb|tvdb):/.test(term) ? 'Add to ' : 'Search ') + app);
        assert.equal(button.getRootNode().querySelectorAll('.mdblist-btn').length, 1);
        assert.equal(destination(button), search(app, term));
        const external = setup(t, '<a href="' + url + '">' + title + '</a>', catalog).w.document;
        assert.deepEqual(actions(external), schema ? ['Radarr', 'Sonarr'] : [app]);
        for (const b of external.querySelectorAll('.mdblist-btn')) assert.equal(destination(b), search(b.textContent, term));
    });
}

test('listings, subpages, missing IDs and untitled numeric TVDB movies do not create buttons', t => {
    const invalid = [
        imdb + 'episodes/', imdb + 'fullcredits/', 'https://www.imdb.com/name/nm1234567/',
        ...['movie/550/cast', 'tv/1396/season/1', 'person/287'].map(path => 'https://www.themoviedb.org/' + path),
        ...['series/the-lowdown/episodes/123', 'series/the-lowdown/people/456', '?tab=episode&id=123',
            '?tab=series', 'movies/377642', 'movies', 'movies/god-forbid/people/69550182',
            'movies/god-forbid/artwork', 'movies/god-forbid/trailers'].map(path => 'https://thetvdb.com/' + path)
    ];
    const html = invalid.map(url => '<article><a href="' + url + '">' + (url.endsWith('377642') ? '' : 'A title') + '</a></article>').join('');
    assert.deepEqual(actions(setup(t, html, catalog).w.document), []);
});

test('ambiguous IMDb links respect the configured preference and ignore tracking parameters', t => {
    for (const [preference, expected] of [['both', ['Radarr', 'Sonarr']], ['radarr', ['Radarr']], ['sonarr', ['Sonarr']]]) {
        const html = '<a href="' + imdb + '?ref_=fn_all_ttl_1">IMDb</a>';
        const doc = setup(t, html, catalog, { ambiguousImdbBehavior: preference }).w.document;
        assert.deepEqual(actions(doc), expected);
        for (const b of doc.querySelectorAll('.mdblist-btn')) assert.equal(destination(b), search(b.textContent, 'imdb:tt1234567'));
    }
});

test('repeated title metadata keeps the same button and corrected titles update its destination', async t => {
    const h = setup(t, '<h1>Last Seen</h1>', 'https://thetvdb.com/series/the-dispatcher');
    const doc = h.w.document, before = providerButton(doc);
    for (const title of ['Last Seen', 'The Dispatcher']) {
        doc.querySelector('h1').textContent = title;
        await h.settle();
        assert.equal(providerButton(doc), before);
        assert.equal(destination(before), search('Sonarr', title));
    }
});

test('links adopted from a different window work without instanceof checks', async t => {
    const h = setup(t, '<article></article>', catalog);
    const doc = h.w.document, frame = doc.body.appendChild(doc.createElement('iframe'));
    for (const tag of ['div', 'a']) {
        const node = frame.contentDocument.createElement(tag);
        node.setAttribute('href', imdb);
        doc.querySelector('article').append(node);
        assert.ok(!(node instanceof h.w.Element));
        await h.settle();
        assert.deepEqual(actions(doc), tag === 'a' ? ['Radarr', 'Sonarr'] : []);
    }
});

test('Google controls escape flipped headers but stay beside non-heading links', async t => {
    const h = setup(t, '<section id="header"><div style="transform:matrix(1,0,0,-1,0,0)"><a href="' + imdb
        + '"><h3>Title</h3></a></div></section><section><h3>Overview</h3><a id="panel" href="https://www.imdb.com/title/tt2345678/">IMDb</a></section>', google);
    const doc = h.w.document;
    const wrappers = () => ['header', 'panel'].map(id => doc.getElementById(id).nextElementSibling);
    const before = wrappers();
    for (const wrapper of before) assert.ok(wrapper.matches('.mdblist-link-wrap'));
    h.w.dispatchEvent(new h.w.Event('focus'));
    await h.settle();
    assert.equal(doc.querySelectorAll('.mdblist-link-wrap').length, 2);
    wrappers().forEach((wrapper, i) => assert.equal(wrapper, before[i]));
});

test('TMDB peers classify matching IMDb headings across provider suffixes and years', t => {
    const cases = [['Fight Club (1999)', 'movie/550', 'Radarr'], ['Breaking Bad (2008)', 'tv/1396', 'Sonarr'],
        ['The Social Reckoning (2026)', 'movie/123', 'Radarr']];
    const html = cases.map(([name, path], i) => '<article><a href="https://www.imdb.com/title/tt000000' + i + '/"><h3>' + name
        + '</h3></a></article><article><a href="https://www.themoviedb.org/' + path + '"><h3>' + name + ' - TMDB</h3></a></article>').join('');
    const doc = setup(t, html, google).w.document;
    doc.querySelectorAll('article').forEach((card, i) => assert.deepEqual(actions(card), [cases[Math.floor(i / 2)][2]]));
});

test('TVDB series use the first valid query ID before link metadata', t => {
    const html = ['?id=42&ID=43&seriesid=44', '?id=bad&SeriesId=45', '', ''].map((query, i) =>
        '<article><a href="https://thetvdb.com/series/show' + query + '" '
        + (i < 3 ? 'data-tvdb-id="46"' : 'data-series-id="47"') + '>Show</a></article>').join('');
    const doc = setup(t, html, catalog).w.document;
    const urls = [...doc.querySelectorAll('.mdblist-btn')].map(destination);
    assert.deepEqual(urls, [42, 45, 46, 47].map(id => search('Sonarr', 'tvdb:' + id)));
});

test('IMDb matches graph records by ID, handles conflicts and follows nested season parents', async t => {
    const schema = { '@graph': [
        { '@type': 'TVSeries', url: '/title/tt77/' },
        { '@type': ['CreativeWork', 'Movie'], '@id': imdb }
    ] };
    const h = setup(t, '<script type="application/ld+json">' + JSON.stringify(schema) + '</script>', imdb);
    const doc = h.w.document;
    assert.equal(destination(providerButton(doc)), search('Radarr', 'imdb:tt1234567'));
    schema['@graph'].push({ '@type': 'TVSeries', url: imdb });
    const other = setup(t, '<script type="application/ld+json">' + JSON.stringify(schema) + '</script>', imdb).w.document;
    assert.deepEqual(actions(providerButton(other).getRootNode()), ['Add to Radarr', 'Add to Sonarr']);
    schema['@graph'].push({ '@type': 'TVEpisode', url: imdb, partOfSeason: { partOfSeries: { '@id': '/title/tt77/' } } });
    doc.querySelector('script').textContent = JSON.stringify(schema);
    await h.settle();
    assert.equal(destination(providerButton(doc)), search('Sonarr', 'imdb:tt77'));
});
