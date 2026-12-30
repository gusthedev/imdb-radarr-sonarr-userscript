// ==UserScript==
// @name         IMDb to Radarr/Sonarr (Shared Core)
// @namespace    shared.imdb.radarr.sonarr
// @version      5.8.13
// @description  Adds Radarr and Sonarr controls for canonical IMDb, TMDB, and TVDB titles using loader-provided endpoints.
// @match        *://*/*
// @exclude      *://mdblist.com/*
// @exclude      *://*.mdblist.com/*
// @exclude      *://x.com/*
// @exclude      *://*.x.com/*
// @exclude      *://twitter.com/*
// @exclude      *://*.twitter.com/*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    const CORE_VERSION = '5.8.13';
    const INSTANCE_KEY = Symbol.for('shared.imdb.radarr.sonarr.instance');
    if (globalThis[INSTANCE_KEY]) return;

    // Existing loaders evaluate this core directly, bypassing @exclude metadata.
    // Mark an intentional no-op as initialized so they never restore an older,
    // active core on these sites. Do not touch the DOM or navigation APIs.
    const loaderConfig = globalThis.IMDB_RS_CONFIG;
    const pageHostname = normalizeHostname(location.hostname);
    const matchesDomain = domain => domain && (pageHostname === domain || pageHostname.endsWith('.' + domain));
    if (['x.com', 'twitter.com'].some(matchesDomain) || (Array.isArray(loaderConfig?.excludedDomains)
        && loaderConfig.excludedDomains.some(domain => matchesDomain(normalizeHostname(domain))))) {
        globalThis[INSTANCE_KEY] = Object.freeze({ version: CORE_VERSION, disabled: true });
        return;
    }

    function normalizeBaseUrl(value, label) {
        const url = new URL(String(value || ''));
        if (!['https:', 'http:'].includes(url.protocol)) {
            throw new Error(`${label} must use HTTP or HTTPS.`);
        }
        url.pathname = url.pathname.replace(/\/$/, '');
        url.search = '';
        url.hash = '';
        return url.href.replace(/\/$/, '');
    }

    function normalizeHostname(value) {
        return String(value || '').toLowerCase().replace(/^\.+|\.+$/g, '');
    }

    let baseUrls;
    try {
        if (!loaderConfig) throw new Error('Install this script through its configured loader.');
        baseUrls = {
            tv: normalizeBaseUrl(loaderConfig.sonarrBaseUrl, 'Sonarr URL'),
            movie: normalizeBaseUrl(loaderConfig.radarrBaseUrl, 'Radarr URL')
        };
    } catch (error) {
        console.error('[IMDb to Radarr/Sonarr] Invalid loader configuration.', error);
        return;
    }

    const services = ['movie', 'tv'];
    const ambiguousTypes = loaderConfig.ambiguousImdbBehavior === 'sonarr' ? ['tv']
        : loaderConfig.ambiguousImdbBehavior === 'radarr' ? ['movie'] : services;
    const providerPage = ['imdb.com', 'themoviedb.org', 'thetvdb.com'].some(matchesDomain);
    const TVDB_LINK = 'a[href*="thetvdb.com/"]';
    const TVDB_IDS = ['data-tvdb-id', 'data-series-id'];
    const PEERS = 'a[href*="themoviedb.org/"], ' + TVDB_LINK;
    const LINK_SELECTOR = 'a[href*="imdb.com/title/"], ' + PEERS;
    const TITLE_HINTS = 'a[href*="wikipedia.org/wiki/"], a[href*="tv.apple.com/"]';
    const CONTROL_SELECTOR = '.mdblist-link-wrap[data-imdb-rs-control="true"]';
    const PAGE_CONTROL_ID = 'imdb-rs-page-control';
    const HEADING = 'h1, h2, h3, h4, [role="heading"]';
    const isGoogle = /(^|\.)google\.[a-z.]+$/.test(pageHostname);
    const isDuckDuckGo = matchesDomain('duckduckgo.com');
    const isReddit = matchesDomain('reddit.com');
    const usePeers = isGoogle || isDuckDuckGo;
    const TV_PATTERNS = [
        /\btv\s+(?:mini[- ]?series|series|show)\b/i,
        /\bmini[- ]?series\b/i,
        /\blimited\s+series\b/i,
        /\b(?:miniss[eé]rie|miniserie|s[eé]rie(?:\s+de)?\s+(?:tv|televis[aã]o|televisi[oó]n))\b/i,
        /\b(?:temporada|epis[oó]dio)\s*\d{1,3}\b/i,
        /\b(?:19|20)\d{2}\s*[–—-]\s*(?:(?:19|20)\d{2}|\)|present\b)/i,
        /\bseason\s*\d{1,2}\b/i,
        /\bepisode\s*\d{1,3}\b/i,
        /\bep\.?\s*\d{1,3}\b/i,
        /\bs\d{1,2}e\d{1,3}\b/i
    ];

    // Safari userscript managers can expose DOM nodes through cross-realm
    // wrappers. Node-type and tag-name checks work across those boundaries,
    // while `instanceof Element` / `HTMLAnchorElement` may silently fail.
    const isElementNode = node => node?.nodeType === 1;
    const isAnchorNode = node => node?.localName === 'a';

    // Both placements use the same controls. Keep selectors scoped for inline results.
    const controlCSS = `
        .mdblist-link-wrap, .imdb-rs-actions {
            display: inline-flex !important; align-items: center !important;
            gap: 5px !important; vertical-align: middle !important; flex-wrap: wrap !important;
            max-width: 100% !important; direction: ltr !important; transform: none !important;
            color-scheme: light dark;
        }
        .mdblist-link-wrap { position: relative !important; margin: 4px 0 4px 5px !important; }
        .mdblist-link-wrap[data-promoted] { display:none !important; }
        .mdblist-btn, .imdb-rs-more {
            all: initial !important;
            --ink: #424b58; --surface: #f3f5f7; --edge: #cbd1d9;
            box-sizing: border-box !important; display: inline-flex !important;
            align-items: center !important; justify-content: center !important; gap: 6px !important;
            min-height: 30px !important; padding: 4px 10px !important;
            border: 1px solid var(--edge) !important; border-radius: 999px !important;
            background: var(--surface) !important; color: var(--ink) !important;
            font: 600 12px/1.25 system-ui, -apple-system, sans-serif !important;
            white-space: nowrap !important; cursor: pointer !important; touch-action: manipulation !important;
        }
        .mdblist-btn[data-service="movie"] { --ink: #714800; --surface: #fff5d9; --edge: #eaca7a; }
        .mdblist-btn[data-service="tv"] { --ink: #005773; --surface: #e2f6ff; --edge: #99d3e7; }
        .mdblist-btn[data-present] { --ink: #11603e; --surface: #e5f8ee; --edge: #93d6b4; }
        .imdb-rs-more { min-width: 30px !important; padding: 4px !important; }
        .mdblist-btn svg, .imdb-rs-more svg {
            display: block !important; width: 15px !important; height: 15px !important;
            pointer-events: none !important; fill: none !important; stroke: currentColor !important;
        }
        .mdblist-btn:hover, .imdb-rs-more:hover {
            border-color: currentColor !important;
            opacity: 1 !important; visibility: visible !important;
            filter: none !important; -webkit-filter: none !important;
        }
        .mdblist-btn:focus-visible, .imdb-rs-more:focus-visible {
            outline: 2px solid #3986ea !important; outline-offset: 2px !important;
        }
        @media (pointer: coarse) {
            .mdblist-btn, .imdb-rs-more { min-height: 44px !important; min-width: 44px !important; font-size: 14px !important; }
        }
        @media (prefers-color-scheme: dark) {
            .imdb-rs-more { --ink: #dce2ee; --surface: #252930; --edge: #515965; }
            .mdblist-btn[data-service="movie"] { --ink: #ffda80; --surface: #382d19; --edge: #796137; }
            .mdblist-btn[data-service="tv"] { --ink: #8ee0ff; --surface: #102e3e; --edge: #366980; }
            .mdblist-btn[data-present] { --ink: #95e9bf; --surface: #133527; --edge: #387258; }
        }
    `;
    function addStyles() {
        if (document.getElementById('mdblist-userscript-styles')) return;
        const style = document.createElement('style');
        style.id = 'mdblist-userscript-styles';
        style.textContent = controlCSS;
        (document.head || document.documentElement).appendChild(style);
    }

    function icon(type) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS(svg.namespaceURI, 'path');
        path.setAttribute('stroke-width', type === 'more' ? '3.5' : '1.9');
        path.setAttribute('stroke-linecap', 'round');
        path.setAttribute('stroke-linejoin', 'round');
        path.setAttribute('d', {
            movie: 'M2 10h20v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z M2 10 1 6l19-4 1 4z M6 5l4 3m3-4 4 3',
            tv: 'M4 6h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z M8 2l4 4 4-4 M8 22h8',
            more: 'M5 12h.01M12 12h.01M19 12h.01'
        }[type]);
        svg.appendChild(path);
        return svg;
    }

    function textWithoutControls(element) {
        if (!element) return '';
        if (!element.querySelector(CONTROL_SELECTOR)) return element.textContent.trim();
        // Walk text while skipping our controls; avoid cloning entire result cards.
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
            acceptNode: node => node.nodeType === 3 ? NodeFilter.FILTER_ACCEPT
                : node.matches(CONTROL_SELECTOR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
        });
        let text = '', node;
        while ((node = walker.nextNode())) text += node.textContent;
        return text.trim();
    }

    function tvdbTitle(link, slug) {
        const text = link === location ? textWithoutControls(document.querySelector('h1')) || document.title
            : isAnchorNode(link) ? textWithoutControls(link.querySelector(HEADING)) || textWithoutControls(link) : '';
        const firstLine = text.split(/\n/)[0]
            .replace(/\s*[-–—|]\s*thetvdb(?:\.com)?\s*$/i, '').trim();
        if (firstLine && !/^(?:https?:\/\/|(?:the)?tvdb(?:\.com)?(?:$|\s*(?:[›>]|movie id\b)))/i.test(firstLine)) {
            return firstLine;
        }
        return /^\d+$/.test(slug) ? '' : decodeURIComponent(slug).replace(/[-_]+/g, ' ').trim();
    }

    // Only exact provider IDs can identify entries in the library index.
    // A numeric TVDB movie path still uses a title search in Radarr.
    function exactReference(source, id, type) {
        const term = source + ':' + id;
        return { source, id, type, term, libraryKey: term };
    }

    function extractMediaReference(link, href = link.href ?? link) {
        try {
            const url = new URL(href, location.href);
            const hostname = url.hostname;

            if (/(^|\.)imdb\.com$/i.test(hostname)) {
                const id = url.pathname.match(/^\/title\/(tt\d+)\/?$/i)?.[1];
                return id ? exactReference('imdb', id, null) : null;
            }

            if (/(^|\.)themoviedb\.org$/i.test(hostname)) {
                const match = url.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(movie|tv)\/(\d+)(?:-[^/]+)?\/?$/i);
                if (!match) return null;
                const type = match[1].toLowerCase();
                return exactReference('tmdb', match[2], type);
            }

            if (/(^|\.)thetvdb\.com$/i.test(hostname)) {
                const path = url.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(movies|series)\/([^/?#]+)\/?$/i);
                if (!path && !/^\/(?:index\.php)?$/i.test(url.pathname)) return null;
                const slug = path?.[2] || '';
                const type = path?.[1].toLowerCase() === 'movies' ? 'movie' : 'tv';
                if (type === 'tv') {
                    const params = Object.create(null);
                    for (const [name, value] of url.searchParams) {
                        const key = name.toLowerCase();
                        if (key === 'tab' || ((key === 'id' || key === 'seriesid') && /^\d+$/.test(value))) {
                            params[key] ??= value;
                        }
                    }
                    if (!path && params.tab?.toLowerCase() !== 'series') return null;
                    const id = [params.id, params.seriesid, link.dataset?.tvdbId, link.dataset?.seriesId, slug]
                        .find(value => /^\d+$/.test(value));
                    if (id) return exactReference('tvdb', id, type);
                    if (!path) return null;
                }
                const title = tvdbTitle(link, slug);
                return title ? { source: 'tvdb', id: slug, type, term: title } : null;
            }

            return null;
        } catch {
            return null;
        }
    }

    function imdbMetadata(id) {
        const direct = [], matched = [];
        function imdbId(value) {
            const href = typeof value === 'string' ? value : value?.url || value?.['@id'];
            if (typeof href !== 'string') return null;
            const ref = extractMediaReference(href);
            return ref?.source === 'imdb' ? ref.id : null;
        }
        const inspect = (value, topLevel = false) => {
            if (!value || typeof value !== 'object') return;
            if (Array.isArray(value)) { value.forEach(item => inspect(item, topLevel)); return; }
            const types = [value['@type']].flat(Infinity);
            const child = types.some(type => /^tv(?:episode|season)$/i.test(type));
            const tv = child || types.some(type => /^tv(?:mini)?series$/i.test(type));
            if (tv || types.some(type => /^(?:movie|film|tvmovie)$/i.test(type))) {
                const record = { type: tv ? 'tv' : 'movie', child };
                if (child) record.series = imdbId(value.partOfSeries) || imdbId(value.partOfSeason?.partOfSeries);
                if (imdbId(value) === id) matched.push(record);
                else if (topLevel && !value.url && !value['@id']) direct.push(record);
            }
            if (value['@graph']) inspect(value['@graph'], false);
            if (value.mainEntity) inspect(value.mainEntity, true);
        };
        for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
            try { inspect(JSON.parse(script.textContent || ''), true); } catch { /* Incomplete hydration. */ }
        }
        return matched.length ? matched : direct;
    }

    let providerCache;

    // Only cache provider metadata. Guesses, title strings and library membership stay transient.
    const knownTypes = new Map();
    function knownType(id) {
        if (!knownTypes.has(id)) {
            let type;
            try { type = loaderConfig.getTitleType?.(id); } catch { /* Storage unavailable. */ }
            knownTypes.set(id, type === 'movie' || type === 'tv' ? type : null);
        }
        return knownTypes.get(id);
    }

    function currentPageReference() {
        if (providerCache?.href === location.href) return providerCache.reference;
        let reference = extractMediaReference(location);
        if (reference?.source === 'imdb') {
            const records = imdbMetadata(reference.id);
            if (records.some(record => record.child)) {
                // Duplicate episode records may omit the parent or disagree about it.
                const parents = new Set(records.map(record => record.series).filter(id => id && id !== reference.id));
                const [series] = parents;
                reference = parents.size === 1
                    ? { ...exactReference('imdb', series, 'tv'), parent: true }
                    : null;
            } else if (!records.length) {
                reference.hint = titleType(document.title);
            } else if (records.every(record => record.type === records[0].type)) {
                reference.type = records[0].type;
            }
            if (reference?.type && reference.type !== knownType(reference.id)) {
                knownTypes.set(reference.id, reference.type);
                try { loaderConfig.rememberTitleType?.(reference.id, reference.type); } catch { /* Optional. */ }
            }
        }
        providerCache = { href: location.href, reference };
        return reference;
    }

    function findResultContainer(link) {
        if (isGoogle) {
            // Citations may have no heading yet. Never borrow one from a
            // different search result and end up watching the entire page.
            if (location.pathname === '/search') return link.parentElement;
            let node = link.parentElement;
            for (let depth = 0; node && depth < 10; depth++, node = node.parentElement) {
                if (node.querySelector('h3, [role="heading"]')) return node;
            }
            return null;
        }
        let card;
        if (isDuckDuckGo) card = link.closest('[data-testid="result"], article, .result');
        else if (isReddit) card = link.closest('shreddit-post, article, div[data-testid="post-container"], div[data-click-id="text"]');
        else card = link.closest('article, li, [role="article"], [role="listitem"]') || link.parentElement;
        // The button is a sibling of the link, even when the link itself is the card.
        return card === link ? link.parentElement : card;
    }

    function titleType(text) {
        if (!text) return null;
        if (/\b(?:tv\s+movie|feature film|motion picture)\b|[([]\s*(?:\d{4}\s+)?(?:movie|film|filme|pel[ií]cula)\b/iu.test(text)) return 'movie';
        return TV_PATTERNS.some(pattern => pattern.test(text)) ? 'tv' : null;
    }

    function typeForLink(link, container) {
        const heading = link.querySelector(HEADING);
        const local = titleType(textWithoutControls(heading))
            || titleType(link.getAttribute('aria-label')) || titleType(link.title)
            || (heading ? null : titleType(textWithoutControls(link)));
        if (local) return local;
        // Only consider labels attached to this title, never a plot synopsis or another title.
        if (heading && (link.firstChild !== heading || heading.nextSibling)) {
            const label = attachedLabel(link, heading);
            if (label) return label;
        }
        if (!container) return null;
        const schema = link.getAttribute('itemtype') || container.getAttribute('itemtype') || '';
        const kind = schema.match(/^https?:\/\/schema\.org\/(Movie|TVSeries|TVMiniSeries)\/?$/i)?.[1];
        if (kind) return kind.toLowerCase() === 'movie' ? 'movie' : 'tv';
        return attachedLabel(container, link);
    }

    function attachedLabel(container, title) {
        for (const node of container.childNodes) {
            if (node === title || node.contains(title) || node.matches?.(CONTROL_SELECTOR)) continue;
            const label = node.textContent?.trim();
            if (!label || label.length > 48) continue;
            if (/^(?:\d{1,3}\s+)?(?:seasons?|episodes?)(?:\s+\d{1,3})?$/i.test(label)) return 'tv';
            const match = label.match(/^[·|(\s]*(?:\d{4}\s*[·|–-]?\s*)?(movie|film|filme|pel[ií]cula|tv movie|tv (?:mini[- ]?series|series|show)|limited series|mini[- ]?series|s[eé]rie de tv)\s*(?:[·|–-]?\s*\d{4})?[)\s]*$/iu);
            if (match) return titleType(`(${match[1]})`);
        }
        return null;
    }

    function normalizeComparableTitle(value) {
        return String(value || '')
            .normalize('NFKD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s*[-–—|]\s*(?:imdb|tmdb|themoviedb|thetvdb|the movie database(?:\s*\(tmdb\))?)(?:\.com)?\s*$/i, '')
            .toLowerCase()
            .replace(/[^\p{L}\p{N}]+/gu, ' ')
            .trim();
    }

    function comparableTitleForLink(link) {
        return normalizeComparableTitle(textWithoutControls(link.querySelector(HEADING) || link));
    }

    function resolveTypes(reference, link, container) {
        if (reference.type) return { types: [reference.type] };
        const known = knownType(reference.id);
        if (known) return { types: [known], reason: 'Confirmed on IMDb' };
        const explicit = reference.hint || (link && typeForLink(link, container));
        if (explicit) return { types: [explicit], reason: 'Type in the title or its label' };
        const peers = link && peerIndexCache?.size && peerIndexCache.get(comparableTitleForLink(link));
        // A peer is only a hint. Check both cached libraries for an exact IMDb match.
        if (peers?.size === 1) return { types: [...peers], check: services, reason: 'Matching result title · check the year' };
        return { types: ambiguousTypes, check: services, reason: 'Type uncertain · choose movie or series' };
    }

    function linkPlacementScore(link) {
        const text = textWithoutControls(link);
        let score = Math.min(text.length, 60);
        if (link.querySelector(HEADING)) score += 200;
        if (link.closest(HEADING)) score += 150;
        if (/^imdb$/i.test(text)) score -= 100;
        if (/^https?:\/\//i.test(text) || /imdb\.com\s*[›>]/i.test(text)) score -= 80;
        return score;
    }

    function referenceKey(reference) {
        return `${reference.source}:${reference.id}:${reference.type || 'unknown'}`;
    }

    const knownContainers = new WeakSet();

    // A placement check and its search scope often inspect the same header.
    let flipCache;
    function isVerticallyFlipped(element) {
        if (!flipCache.has(element)) flipCache.set(element, readFlip(element));
        return flipCache.get(element);
    }

    function readFlip(element) {
        let transform = element.style?.transform || '';
        try {
            transform = globalThis.getComputedStyle(element).transform || transform;
        } catch {
            // Cross-realm DOM wrappers can reject computed-style inspection.
        }
        if (/scaleY\(\s*-/.test(transform)) return true;
        const matrix = transform.match(/^matrix\(([^)]+)\)$/);
        if (!matrix) return false;
        const values = matrix[1].split(',').map(Number);
        return values.length === 6 && Number.isFinite(values[3]) && values[3] < 0;
    }

    function findPlacementTarget(link, container) {
        if (isGoogle && link.querySelector(HEADING)) {
            // Google currently flips part of each organic-result header to
            // reorder the site line and title, then overlays its three-dot menu
            // on that same block. Inserting beside the link inherits the flip
            // and collides with the menu. Place controls after the whole header
            // instead; this also keeps buttons outside the result anchor.
            for (let node = link.parentElement, depth = 0;
                node && depth < 4;
                node = node.parentElement, depth += 1) {
                if (isVerticallyFlipped(node)) return node.parentElement || link;
                if (node === container) break;
            }
        }
        return link;
    }

    function controlSearchScope(container) {
        if (isGoogle) {
            for (let node = container, depth = 0;
                node && depth < 4;
                node = node.parentElement, depth += 1) {
                if (isVerticallyFlipped(node)) {
                    return node.parentElement?.parentElement || node.parentElement || container;
                }
            }
        }
        return container;
    }

    function isCurrentPlacement(wrapper, target) {
        if (wrapper.previousElementSibling === target) return true;
        // Google inserts temporary hover/menu siblings between a result link
        // and our control. Treat the placement as stable while both remain in
        // order under the same parent; otherwise every hover removes and then
        // recreates the button.
        return isGoogle
            && wrapper.parentElement === target.parentElement
            && Boolean(target.compareDocumentPosition?.(wrapper) & 4);
    }

    function createResultControl(key, target) {
        addStyles();
        const wrapper = document.createElement('span');
        wrapper.className = 'mdblist-link-wrap';
        wrapper.dataset.imdbRsControl = 'true';
        wrapper.dataset.mediaKey = key;
        target.insertAdjacentElement('afterend', wrapper);
        return wrapper;
    }

    const librarySnapshots = new Map();
    const libraryInFlight = new Map();
    let libraryGeneration = 0;
    const controls = new Map();

    function indexLibraryItems(rows) {
        const items = new Map();
        for (const row of rows) {
            for (const source of ['imdb', 'tmdb', 'tvdb']) {
                const id = row[source + 'Id'];
                if (!id) continue;
                const key = source + ':' + id;
                if (!items.has(key)) items.set(key, row);
            }
        }
        return items;
    }

    const serviceNames = { movie: 'Radarr', tv: 'Sonarr' };
    const providerNames = { imdb: 'IMDb', tmdb: 'TMDB', tvdb: 'TVDB', search: 'Title search' };

    function match(reference, type) {
        return reference.libraryKey && librarySnapshots.get(type)?.items?.get(reference.libraryKey);
    }

    function decision({ reference, types, reason }) {
        if (reference.source === 'search') return { types, reason };
        if (reference.type) return { types, reason: reference.parent ? 'Parent series on IMDb' : 'Title page or provider URL' };
        const matches = services.filter(type => match(reference, type));
        if (matches.length) return { types: matches, reason: 'Exact IMDb ID in your library' };
        return { types, reason };
    }

    function describe(reference, type, pageLevel) {
        const item = match(reference, type);
        const service = serviceNames[type];
        const state = librarySnapshots.get(type)?.state;
        const label = item ? `✓ In ${service}` : pageLevel ? `${reference.libraryKey ? 'Add to' : 'Search'} ${service}` : service;
        let status;
        if (item) status = `${item.monitored ? 'Monitored' : 'Unmonitored'} · ${item.hasFile ? 'Files available' : 'No files yet'}`;
        else if (!reference.libraryKey) status = 'Title search · Library status needs an exact ID';
        else if (state === 'ready') status = 'Not in library';
        else if (state === 'unavailable') status = 'Library status unavailable';
        else if (state === 'unconfigured' || !loaderConfig.readLibrary) status = 'Library status not configured';
        else status = 'Checking library…';
        const action = item?.titleSlug ? 'Open title' : 'Search';
        const hint = `${item ? 'Already in' : 'Show this title in'} ${service} · ${status} · ${action}`;
        return { label, hint, status, item, action };
    }

    function openTitle(reference, type) {
        const base = baseUrls[type];
        const item = match(reference, type);
        const destination = item?.titleSlug
            ? `${base}/${type === 'tv' ? 'series' : 'movie'}/${encodeURIComponent(item.titleSlug)}`
            : `${base}/add/new?term=${encodeURIComponent(reference.term)}`;
        window.open(destination, '_blank', 'noopener');
    }

    function actionButton(type, handler) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = type === 'more' ? 'imdb-rs-more' : 'mdblist-btn';
        button.dataset.service = type;
        button.append(icon(type), document.createTextNode(''));
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            handler();
        });
        return button;
    }

    function paintButton(button, info) {
        if (button.lastChild?.nodeType !== 3 || button.childNodes.length !== 2) {
            button.replaceChildren(icon(button.dataset.service), document.createTextNode(info.label));
        } else if (button.lastChild.data !== info.label) button.lastChild.data = info.label;
        if (button.title !== info.hint) {
            button.title = info.hint;
            button.setAttribute('aria-label', info.hint);
        }
        button.toggleAttribute('data-present', Boolean(info.item));
    }

    function renderControl(group) {
        const { root, reference, pageLevel, more } = group;
        const { types, reason } = decision(group);
        const previous = [...root.children].filter(child => child.matches('.mdblist-btn'));
        // Keep focused controls alive through late metadata and library responses.
        const active = root.getRootNode().activeElement;
        const keep = new Set();
        for (const type of types) {
            let button = previous.find(b => b.dataset.service === type);
            if (!button) {
                button = actionButton(type, () => openTitle(group.reference, type));
                root.insertBefore(button, type === 'movie' ? root.firstChild : more);
            }
            keep.add(button);
            paintButton(button, describe(reference, type, pageLevel));
        }
        for (const button of previous) {
            if (keep.has(button)) continue;
            if (button === active) keep.values().next().value.focus({ preventScroll: true });
            button.remove();
        }
        if (more.title !== reason) more.title = reason;
        if (details?.group === group) updateDetails();
    }

    function configureControl(root, reference, routing, pageLevel = false) {
        let group = controls.get(root);
        if (!group) {
            const more = actionButton('more', () => showDetails(group));
            more.setAttribute('aria-label', 'Title details and options');
            more.setAttribute('aria-haspopup', 'dialog');
            root.setAttribute('role', 'group');
            root.setAttribute('aria-label', 'Media library');
            root.appendChild(more);
            group = { root, more, pageLevel };
            controls.set(root, group);
        }
        if (details?.group === group && (group.reference.term !== reference.term || group.heading !== routing.heading)) {
            details.dialog.close();
        }
        const changedHeading = isGoogle && !pageLevel && group.heading !== routing.heading;
        Object.assign(group, { reference, ...routing, check: routing.check || routing.types });
        if (changedHeading) group.searchTitle = group.heading && searchHeading(group);
        group.needsHint = !pageLevel && group.types.length === 2 && Boolean(group.searchTitle);
        if (group.needsHint) {
            const hint = googleTypeHint(group);
            if (hint) {
                group.types = [hint.type];
                group.reason = hint.reason;
            }
        }
        renderControl(group);
    }

    function servicesToCheck(group) {
        if (group.reference.type || group.check.length === services.length) return group.check;
        // A match from another result can override a single-service label.
        // Keep checking that match even after the other result disappears.
        const other = group.check[0] === 'movie' ? 'tv' : 'movie';
        return details?.group === group || match(group.reference, other) ? services : group.check;
    }

    function* liveControls() {
        for (const [root, group] of controls) {
            if (root.isConnected) yield group;
            else {
                if (details?.group === group) details.dialog.close();
                controls.delete(root);
            }
        }
    }

    function refreshLibraryStatus(force = false) {
        const types = new Set();
        const enabled = typeof loaderConfig.readLibrary === 'function';
        for (const group of liveControls()) {
            if (force && group.root !== shortcut?.root) renderControl(group);
            if (!enabled || !group.reference.libraryKey) continue;
            for (const type of servicesToCheck(group)) types.add(type);
        }
        if (force) reconcileLibraryShortcut();
        for (const type of types) {
            if (libraryInFlight.has(type)) continue;
            const snapshot = librarySnapshots.get(type);
            const ttl = snapshot?.state === 'ready' ? 5 * 60_000 : 60_000;
            const age = Date.now() - snapshot?.at;
            if (age >= 0 && age < ttl) continue;
            const generation = libraryGeneration;
            const request = Promise.resolve().then(() => {
                if (generation === libraryGeneration) return loaderConfig.readLibrary(type);
            });
            libraryInFlight.set(type, request);
            request.catch(() => ({ state: 'unavailable' })).then(result => {
                if (generation !== libraryGeneration) return;
                libraryInFlight.delete(type);
                const ready = result?.state === 'ready' && Array.isArray(result.rows);
                const previous = librarySnapshots.get(type)?.items;
                librarySnapshots.set(type, {
                    state: ready ? 'ready' : result?.state === 'unconfigured' ? 'unconfigured' : 'unavailable',
                    at: ready && Number.isFinite(result.at) ? result.at : Date.now(),
                    items: ready ? indexLibraryItems(result.rows) : null
                });
                for (const group of liveControls()) {
                    // The shortcut is rendered once below, after its inline owner.
                    if (group.root === shortcut?.root) continue;
                    if (servicesToCheck(group).includes(type)
                        || (group.reference.source === 'imdb' && (match(group.reference, type)
                            || previous?.has(group.reference.libraryKey)))) renderControl(group);
                }
                reconcileLibraryShortcut();
            });
        }
    }

    let details = null;
    function updateDetails() {
        const { group, reason, rows } = details;
        const { reference } = group;
        const choice = decision(group);
        reason.textContent = choice.reason;
        for (const { type, button, status } of rows) {
            const info = describe(reference, type, true);
            const kind = type === 'tv' ? 'Series' : 'Movie';
            paintButton(button, { ...info, label: `${kind} · ${info.action === 'Search' ? 'Search' : 'Open'} ${serviceNames[type]}` });
            status.textContent = info.status;
        }
    }

    function showDetails(group) {
        if (details) return;
        const host = document.createElement('div');
        host.id = 'imdb-rs-details';
        const shadow = host.attachShadow({ mode: 'open' });
        const style = document.createElement('style');
        style.textContent = controlCSS + `
            :host { color-scheme: light dark; }
            dialog { box-sizing:border-box; width:min(360px, calc(100vw - 24px)); padding:18px;
                margin:auto; color:CanvasText; background:Canvas; border:1px solid #8886;
                border-radius:18px; font:14px/1.45 system-ui, sans-serif; box-shadow:0 12px 50px #0003; }
            dialog::backdrop { background:rgba(12,18,30,.38); }
            header, footer { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
            h2 { margin:0; font-size:17px; overflow-wrap:anywhere; }
            p { margin:4px 0 0; font-size:13px; overflow-wrap:anywhere; }
            section, footer { margin-top:14px; padding-top:14px; border-top:1px solid #8885; }
            footer { font-size:12px; }
            button:not(.mdblist-btn) { background:transparent; color:inherit; border:1px solid #8887;
                font:inherit; min-height:36px; border-radius:12px; cursor:pointer; padding:6px 10px; }
            @media (pointer:coarse) { button:not(.mdblist-btn) {min-height:44px} }
        `;
        const dialog = document.createElement('dialog');
        dialog.setAttribute('aria-labelledby', 'heading');
        function append(parent, tag, text) {
            const child = document.createElement(tag);
            if (text) child.textContent = text;
            parent.appendChild(child);
            return child;
        }
        const header = append(dialog, 'header');
        const link = group.owner;
        const title = group.heading || textWithoutControls(group.pageLevel ? document.querySelector('h1') : link?.querySelector(HEADING) || link);
        append(header, 'h2', title && title.length <= 100 ? title : 'Title options').id = 'heading';
        append(header, 'button', 'Done').onclick = () => dialog.close();
        const reason = append(dialog, 'p');
        const reference = group.reference;
        const provider = providerNames[reference.source];
        append(dialog, 'p', `${provider} · ${reference.id}`);
        const rows = [];
        for (const type of reference.type ? [reference.type] : services) {
            const row = append(dialog, 'section');
            const button = actionButton(type, () => {
                openTitle(reference, type);
                dialog.close();
            });
            row.appendChild(button);
            const status = append(row, 'p');
            status.setAttribute('aria-live', 'polite');
            rows.push({ type, button, status });
        }
        const footer = append(dialog, 'footer');
        append(footer, 'span', `Core ${CORE_VERSION}`);
        function option(label, action) {
            if (!action) return;
            append(footer, 'button', label).onclick = event => {
                if (event.isTrusted) action.call(loaderConfig);
            };
        }
        if (['127.0.0.1', 'localhost', '[::1]'].includes(pageHostname)) {
            option('Configure library status', loaderConfig.configureLibrary);
        }
        if (reference.libraryKey) option('Refresh status', loaderConfig.refreshLibrary);
        option('Check for updates', loaderConfig.checkForUpdate);
        option('Settings', loaderConfig.openSettings);
        shadow.append(style, dialog);
        document.documentElement.appendChild(host);
        details = { group, dialog, rows, reason };
        dialog.addEventListener('close', () => {
            details = null;
            host.remove();
            if (group.more.isConnected) group.more.focus({ preventScroll: true });
        }, { once: true });
        dialog.addEventListener('click', event => {
            if (event.target !== dialog) return;
            const rect = dialog.getBoundingClientRect();
            if (event.clientX < rect.left || event.clientX > rect.right ||
                event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
        });
        updateDetails();
        dialog.showModal();
        refreshLibraryStatus();
    }

    function createProviderPageControl(search = false) {
        const host = document.createElement('div');
        host.id = PAGE_CONTROL_ID;
        host.style.cssText = 'all:initial!important;display:block!important;position:fixed!important;'
            + 'right:max(12px,env(safe-area-inset-right))!important;top:calc(10px + env(safe-area-inset-top))!important;'
            + 'max-width:calc(100vw - 24px)!important;z-index:2147483647!important';
        const shadow = host.attachShadow({ mode: 'open' });
        const style = document.createElement('style');
        style.textContent = controlCSS + `
            .imdb-rs-actions { background:Canvas; padding:5px; border:1px solid #8886;
                box-sizing:border-box; border-radius:22px; justify-content:flex-end;
                box-shadow:0 3px 14px #0002; }
            .mdblist-btn { min-height:34px !important; font-size:13px !important; }
            @media (pointer:coarse) {
                .mdblist-btn { min-height:44px !important; }
            }
        `;
        if (search) {
            // Leave the Google profile, search and settings buttons accessible.
            host.style.setProperty('top', 'calc(88px + env(safe-area-inset-top))', 'important');
            style.textContent += `
                :host { color-scheme:light dark !important; border-radius:18px !important;
                    background:Canvas !important; border:1px solid #8885 !important;
                    box-shadow:0 3px 16px #18233020 !important; }
                .search-title { display:flex; align-items:center; gap:6px; justify-content:space-between;
                    color:CanvasText; padding:4px 5px 0 12px; font:600 13px/1.35 system-ui,sans-serif; }
                .search-title strong, .search-title select { max-width:min(248px,calc(100vw - 96px));
                    min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
                .search-title select { font:inherit; color:inherit; background:Canvas; border:1px solid #8885;
                    border-radius:8px; padding:4px; }
                .search-title button { border:0; border-radius:50%; background:transparent;
                    color:inherit; width:28px; height:28px; font-size:19px; cursor:pointer; }
                .search-title button:hover { background:#8882; }
                .imdb-rs-actions { display:flex !important; justify-content:flex-end;
                    padding:3px 7px 7px; border:0; box-shadow:none; }
                @media (pointer:coarse) {
                    .search-title button { min-width:44px; height:44px; }
                    .search-title select { min-height:44px; }
                }
                @media (max-width:700px) {
                    :host { top:calc(116px + env(safe-area-inset-top)) !important; }
                    .mdblist-btn { padding:4px 8px !important; }
                }
            `;
        }
        const control = document.createElement('div');
        control.className = 'imdb-rs-actions';
        shadow.append(style, control);
        document.documentElement.appendChild(host);
        return host;
    }

    function reconcileProviderPageControl() {
        const reference = currentPageReference();
        const existing = document.getElementById(PAGE_CONTROL_ID);
        if (!reference) {
            existing?.remove();
            return;
        }
        const host = existing || createProviderPageControl();
        const control = host.shadowRoot?.querySelector('.imdb-rs-actions');
        if (!control) return;
        const prior = controls.get(control);
        if (prior?.reference === reference) return;
        const routing = resolveTypes(reference);
        const signature = JSON.stringify([referenceKey(reference), reference.term, routing.types]);
        if (prior?.signature === signature) {
            prior.reference = reference;
            return;
        }
        if (details?.group.root === control) details.dialog.close();
        routing.signature = signature;
        configureControl(control, reference, routing, true);
    }

    // Search words rank existing controls. They never gate a provider link.
    let lastSearch, currentIntent;
    function searchIntent() {
        if (!isGoogle || location.pathname !== '/search') return null;
        if (lastSearch === location.search) return currentIntent;
        lastSearch = location.search;
        const params = new URLSearchParams(location.search);
        const query = params.get('q') || '';
        const text = query.replace(/\bsite:\S+/gi, '').trim();
        const general = !params.get('tbm') && (!params.get('udm') || params.get('udm') === '14');
        const type = /\b(?:tv movie|movie|film|filme|pel[ií]cula)\b/iu.test(text) ? 'movie'
            : /\b(?:tv|series|show|s[eé]rie|miniseries|seasons?|episodes?)\b/iu.test(text) ? 'tv' : null;
        const words = normalizeComparableTitle(text.replace(/\b(?:imdb|tmdb|thetvdb|tvdb)(?:\.com)?\b/gi, ' ')
            .replace(/\b(?:tv movie|tv (?:mini[- ]?series|series|show)|movie|film|filme|pel[ií]cula|tv|series|show|s[eé]rie|miniseries|(?:seasons?|episodes?)(?:\s+\d{1,3})?)\b/giu, ' '));
        currentIntent = { query, type, words, general };
        return currentIntent;
    }

    function searchHeading(group) {
        const title = group.heading.replace(/\s*[-–—|]\s*(?:IMDb|TMDB|TheTVDB(?:\.com)?|The Movie Database(?: \(TMDB\))?)\s*$/i, '').trim();
        const base = title.replace(/\s*\((?:(?:TV |Mini|Limited )?(?:Series|Mini[ -]?Series|Show|Movie|Film|Special)\b|(?:19|20)\d\d\b)[^)]*\)?\s*$/i, '');
        const name = normalizeComparableTitle(base);
        if (!name || /^(?:imdb|thetvdb|tmdb|tvdb|read more)$/.test(name)) return null;
        const year = title.slice(base.length).match(/\b(?:19|20)\d{2}\b/)?.[0];
        // Google can cut the heading midway through IMDb's type and date range.
        // The action already identifies the service. Keep the release year legible.
        const label = year ? `${base.trim()} (${year})` : title;
        return { title: label, name, year };
    }

    function matchesTitleWords(name, term) {
        if (term.length < 5 || term.length > name.length) return false;
        if ((' ' + name + ' ').includes(' ' + term + ' ')) return true;
        // A title followed by the performer's first name can appear in the
        // opposite order in a heading. Require every word in that one title.
        if (!term.includes(' ')) return false;
        const remaining = name.split(' ');
        for (const word of term.split(' ')) {
            const index = remaining.indexOf(word);
            if (index === -1) return false;
            remaining.splice(index, 1);
        }
        return true;
    }

    function searchCandidate(group, intent) {
        const { reference } = group;
        const { types } = decision(group);
        if (!group.searchTitle) {
            const title = reference.libraryKey ? providerNames[reference.source] + ' · ' + reference.id : reference.term;
            return { group, types, title, rank: -1 };
        }
        const { title, name, year } = group.searchTitle;
        const dated = year && intent.words !== name && matchesSearchTitle(intent.words, name, year);
        const wanted = dated ? year : intent.words === name ? null : intent.words.match(/\b(?:19|20)\d{2}\b/)?.[0];
        const term = dated ? name : wanted ? intent.words.replace(wanted, '').trim().replace(/ +/g, ' ') : intent.words;
        const item = year && types.length === 1 && match(reference, types[0]);
        // Prefer a complete title, then reordered words or a title with an extra actor name.
        let rank = term === name ? 12 : matchesTitleWords(name, term) ? 8
            : (' ' + term + ' ').includes(' ' + name + ' ') ? 4 + name.length / term.length : 0;
        if (wanted && year) rank += wanted === year ? 2 : -2;
        if (dated && intent.words === name + ' ' + year) rank++;
        if (intent.type && !types.includes(intent.type)) rank--;
        return { group, title, year, name, rank, item, types };
    }

    // A typed URL can identify a title even when Google omits a provider.
    function typedTitle(link) {
        let url, path;
        try {
            url = new URL(link.href);
            path = decodeURIComponent(url.pathname);
        } catch { return null; }
        if (!/^https?:$/.test(url.protocol)) return null;
        if (/(^|\.)wikipedia\.org$/.test(normalizeHostname(url.hostname))) {
            const page = path.replace(/_/g, ' ').match(/^\/wiki\/([^/]+?) \((?:((?:19|20)\d{2}) )?(TV series|television series|TV miniseries|film)\)$/i);
            if (page) return { title: page[1], year: page[2], type: page[3].toLowerCase() === 'film' ? 'movie' : 'tv' };
        } else if (url.hostname === 'tv.apple.com') {
            const page = path.match(/^\/(?:[a-z]{2}\/)?(show|movie)\/([^/]+)\/umc\.cmc\.[a-z0-9]+\/?$/i);
            if (!page) return null;
            const slug = page[2].replace(/-/g, ' ');
            const heading = textWithoutControls(link.querySelector(HEADING) || link)
                .replace(/^watch\s+/i, '').replace(/\s*[-–—|]\s*apple tv\+?$/i, '');
            const dated = heading.match(/^(.+?)\s+\(((?:19|20)\d{2})\)$/);
            const type = page[1].toLowerCase() === 'show' ? 'tv' : 'movie';
            const name = normalizeComparableTitle(slug);
            if (dated && normalizeComparableTitle(dated[1]) === name) {
                return { title: dated[1], year: dated[2], type };
            }
            return { title: normalizeComparableTitle(heading) === name ? heading : slug, type };
        }
        return null;
    }

    // A related search can disambiguate a dated IMDb result. Require the
    // displayed label and the actual Google query to say the same thing.
    const RELATED_SEARCH = 'a[href*="/search?"]:is([href*="("], [href*="%28"])';
    function relatedType(link) {
        if (link.origin !== location.origin || link.pathname !== '/search') return;
        const query = new URLSearchParams(link.search).get('q');
        if (!query || query.length > 180) return;
        const parts = query.match(/^(.+?)\s+\(((?:19|20)\d{2}) (movie|film|tv series|tv show|miniseries)\)$/i);
        if (!parts || query !== link.textContent.trim()) return;
        return {
            name: normalizeComparableTitle(parts[1]), year: parts[2],
            type: /^(movie|film)$/i.test(parts[3]) ? 'movie' : 'tv', related: true
        };
    }

    // A title label may appear well below the first 40 review headings.
    // Index one set of results for all ambiguous IMDb controls.
    const RESULT_LABELS = TITLE_HINTS + ', a[href*="imdb.com/title/"][aria-label], ' + RELATED_SEARCH;
    const RESULT_HINTS = RESULT_LABELS + ', a[href] h3, a[href] [role="heading"]';
    const RESULT_CARD = 'article, [data-sokoban-container], .MjjYud, .g';
    const SNIPPET = '[data-sncf], .VwiC3b, p';
    let googleHints, hintCards;
    function resultHints() {
        if (googleHints) return googleHints;
        const byTitle = new Map(), byId = new Map(), titles = [];
        // These links can gain or lose a year through text edits alone.
        const textLabels = new WeakSet();
        function index(map, key, value) {
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(value);
        }
        hintCards = new WeakSet();
        let reviews = 0;
        for (const node of document.querySelectorAll(RESULT_HINTS)) {
            if (isAnchorNode(node)) {
                if (node.matches(RELATED_SEARCH)) {
                    textLabels.add(node);
                    const related = relatedType(node);
                    if (related) index(byTitle, related.name, related);
                } else if (node.matches(TITLE_HINTS)) {
                    const typed = typedTitle(node);
                    if (typed) {
                        if (node.hostname === 'tv.apple.com') textLabels.add(node);
                        typed.name = normalizeComparableTitle(typed.title);
                        index(byTitle, typed.name, typed);
                        titles.push(typed);
                    }
                } else {
                    const type = titleType(node.getAttribute('aria-label'));
                    const ref = type && extractMediaReference(node);
                    if (ref?.source === 'imdb') index(byId, ref.id, type);
                }
                continue;
            }
            if (reviews >= 40) continue;
            const link = node.closest('a[href]');
            if (!link?.hostname || link.matches(LINK_SELECTOR + ', ' + RESULT_LABELS)) continue;
            reviews++;
            const heading = node.textContent.slice(0, 180);
            const card = link.closest(RESULT_CARD);
            if (card) hintCards.add(card);
            const snippet = card?.querySelector(HEADING) === node && card.querySelector(SNIPPET);
            const text = heading + ' ' + (snippet ? snippet.textContent.slice(0, 360) : '');
            const movie = /\b(?:movies?|films?)\b/i.test(text);
            const tv = /\b(?:episodes?|seasons?|tv series|tv show)\b/i.test(text);
            if (movie === tv) continue;
            // A colon can introduce a subtitle, as in Alien: Earth.
            const title = heading.split(/\s*[|–—(]|\s+-\s+/)[0]
                .replace(/:\s*(?:(?:movie|film|tv series|tv show)(?: reviews?)?|(?:season|episode)s?(?: \d+)?)\s*$/i, '');
            const name = normalizeComparableTitle(title.replace(/^watch\s+/i, ''));
            const year = heading.slice(title.length).match(/\b(?:19|20)\d{2}\b/)?.[0];
            index(byTitle, name, { year, type: movie ? 'movie' : 'tv', host: link.hostname.replace(/^www\./, '') });
        }
        googleHints = { byTitle, byId, titles, textLabels };
        return googleHints;
    }

    function googleTypeHint(group) {
        const intent = searchIntent();
        if (!intent?.general) return null;
        const { name, year } = group.searchTitle;
        const { byTitle, byId } = resultHints();
        const labels = new Set(byId.get(group.reference.id)), related = new Set();
        const years = new Set(), votes = { movie: new Set(), tv: new Set() };
        for (const hint of byTitle.get(name) || []) {
            if (year && hint.year && hint.year !== year) continue;
            if (hint.related) {
                if (hint.year === year) related.add(hint.type);
            } else if (hint.host) {
                votes[hint.type].add(hint.host);
                if (hint.year) years.add(hint.year);
            } else labels.add(hint.type);
        }
        if (labels.size === 1) return { type: [...labels][0], reason: 'Matching title or IMDb label on Google' };
        if (labels.size > 1 || years.size > 1 || (votes.movie.size && votes.tv.size)) return null;
        for (const type of services) {
            if (votes[type].size >= 2) return { type, reason: 'Multiple results agree on the title type' };
        }
        if (intent.type && matchesSearchTitle(intent.words, name, year)) {
            return { type: intent.type, reason: 'Type in your Google search' };
        }
        if (related.size === 1) {
            const [type] = related;
            if (!votes[type === 'movie' ? 'tv' : 'movie'].size && (!intent.type || intent.type === type)) {
                return { type, reason: 'Matching title and year in a related Google search' };
            }
        }
        return null;
    }

    function matchesSearchTitle(words, name, year) {
        // Only a separately confirmed year can qualify the full title. Keep
        // numbers in names like 1917 or Blade Runner 2049 intact.
        return words === name || Boolean(year && (words === name + ' ' + year || words === year + ' ' + name));
    }

    function titleSearchCandidate({ type, words, general }) {
        if (!general || !type || !words) return null;
        const hint = resultHints().titles.find(h => h.type === type && matchesSearchTitle(words, h.name, h.year));
        if (!hint) return null;
        const title = words === hint.name ? hint.title : `${hint.title} (${hint.year})`;
        const reference = { source: 'search', id: hint.title, type, term: hint.title };
        return { title, group: { reference, types: [type], reason: 'Title and type match your Google search' } };
    }

    let shortcut, dismissedQuery;
    function removeShortcut() {
        if (!shortcut) return;
        const { host, root, owner } = shortcut;
        if (details?.group.root === root) details.dialog.close();
        owner?.removeAttribute('data-promoted');
        controls.delete(root);
        host.remove();
        shortcut = null;
    }

    function createShortcut(query) {
        const host = createProviderPageControl(true);
        const root = host.shadowRoot.querySelector('.imdb-rs-actions');
        const bar = document.createElement('div');
        bar.className = 'search-title';
        const title = document.createElement('strong');
        const picker = document.createElement('select');
        picker.setAttribute('aria-label', 'Choose a title');
        picker.onchange = () => {
            shortcut.selected = picker.value;
            reconcileShortcut();
        };
        const close = document.createElement('button');
        close.type = 'button';
        close.textContent = '×';
        close.onclick = () => { dismissedQuery = query; removeShortcut(); };
        bar.append(title, picker, close);
        root.before(bar);
        return { host, root, picker, title, close, query };
    }

    function reconcileLibraryShortcut() {
        // Google can replace a result before the observer runs. Let the DOM
        // batch decide whether to transfer the shortcut or remove it.
        if (shortcut?.owner && !shortcut.owner.isConnected) return;
        reconcileShortcut();
    }

    function reconcileShortcut() {
        if (!isGoogle) return;
        const intent = searchIntent();
        if (shortcut && (!shortcut.host.isConnected || intent?.query !== shortcut.query)) removeShortcut();
        if (dismissedQuery !== intent?.query) dismissedQuery = null;
        if (!intent || dismissedQuery === intent.query) return;

        const candidates = [];
        for (const group of controls.values()) {
            if (group.pageLevel || !group.root.isConnected) continue;
            candidates.push(searchCandidate(group, intent));
        }
        candidates.sort((a, b) => b.rank - a.rank);
        if (!candidates.length) {
            const fallback = titleSearchCandidate(intent);
            if (!fallback) { removeShortcut(); return; }
            candidates.push(fallback);
        }

        // Different providers may describe the same release. Keep the exact
        // library hit when the title, type and release year agree.
        const releases = new Map();
        for (const c of candidates) {
            const ref = c.group.reference;
            const identity = c.year && c.types.length === 1
                ? JSON.stringify([c.name, c.year, c.types[0]]) : referenceKey(ref);
            if (!releases.has(identity)) releases.set(identity, []);
            releases.get(identity).push(c);
        }
        const choices = new Map();
        for (const matches of releases.values()) {
            // Two IDs from the same provider make a cross-provider match ambiguous.
            if (matches.length > 1 && new Set(matches.map(c => c.group.reference.source)).size === matches.length) {
                const best = matches.find(c => c.item) || matches[0];
                choices.set(referenceKey(best.group.reference), best);
            } else {
                for (const c of matches) choices.set(referenceKey(c.group.reference), c);
            }
        }
        shortcut ??= createShortcut(intent.query);
        const { picker, title, root } = shortcut;
        // Keep an explicit choice when the same TVDB link gains or changes its ID.
        const previous = shortcut.selected && controls.get(shortcut.owner);
        if (previous?.reference.source === 'tvdb' && previous.reference.type === 'tv'
            && shortcut.selected === referenceKey(previous.reference)) {
            for (const [key, choice] of choices) {
                if (choice.group.owner === previous.owner && choice.group.reference.source === 'tvdb'
                    && choice.group.reference.type === 'tv') shortcut.selected = key;
            }
        }
        const current = choices.get(shortcut.selected) || choices.values().next().value;
        const { group } = current;
        const titles = new Map();
        for (const { title } of choices.values()) titles.set(title, (titles.get(title) || 0) + 1);
        const options = [...choices].map(([key, c]) => {
            const { source, id } = c.group.reference;
            return [key, titles.get(c.title) > 1 ? `${c.title} · ${providerNames[source]} ${id}` : c.title];
        });
        const signature = JSON.stringify(options);
        if (signature !== shortcut.signature) {
            shortcut.signature = signature;
            const label = group.root ? 'Use inline buttons for this search' : 'Dismiss title search';
            if (shortcut.close.getAttribute('aria-label') !== label) shortcut.close.setAttribute('aria-label', label);
            picker.replaceChildren(...options.map(([key, label]) => new Option(label, key)));
            picker.hidden = options.length === 1;
            title.hidden = !picker.hidden;
        }
        if (title.textContent !== current.title) title.textContent = current.title;
        const key = referenceKey(group.reference);
        if (picker.value !== key) picker.value = key;
        if (shortcut.owner !== group.root) {
            if (details?.group.root === root) details.dialog.close();
            shortcut.owner?.removeAttribute('data-promoted');
            shortcut.owner = group.root;
            group.root?.setAttribute('data-promoted', '');
        }
        configureControl(root, group.reference, {
            types: group.types, check: group.check, reason: group.reason, heading: current.title
        }, true);
    }

    function linksInContainer(container) {
        const links = container.querySelectorAll(LINK_SELECTOR);
        return container.matches?.(LINK_SELECTOR) ? [container, ...links] : links;
    }

    function reconcileContainer(container, links, peerRefs, googleOwners) {
        if (!container.isConnected) return;
        knownContainers.add(container);
        // A partial mutation may cover just one link from a multi-title card.
        links ??= [...linksInContainer(container)].filter(link => findResultContainer(link) === container);
        const groups = new Map();
        for (const link of links) {
            const reference = peerRefs?.has(link) ? peerRefs.get(link) : extractMediaReference(link);
            if (!reference) continue;
            const key = referenceKey(reference);
            const best = groups.get(key);
            if (!best) groups.set(key, { link, reference });
            else {
                const score = linkPlacementScore(link);
                best.score ??= linkPlacementScore(best.link);
                if (score > best.score) groups.set(key, { link, reference, score });
            }
        }

        // Flipped Google headers can put a control outside its own card.
        // Keep only the correctly placed control belonging to this container.
        for (const wrapper of controlSearchScope(container).querySelectorAll(CONTROL_SELECTOR)) {
            const state = controls.get(wrapper);
            if (state ? state.container !== container : !container.contains(wrapper)) continue;
            const best = groups.get(wrapper.dataset.mediaKey);
            if (state && best && !best.wrapper) {
                best.target ??= findPlacementTarget(best.link, container);
                if (isCurrentPlacement(wrapper, best.target)) {
                    best.wrapper = wrapper;
                    continue;
                }
            }
            wrapper.remove();
        }

        for (const [key, { link, reference, score, wrapper, target }] of groups) {
            const other = googleOwners?.get(key);
            if (!wrapper && other?.isConnected && controls.get(other)?.container !== container) {
                // Prefer title results over AI citations, preserving equal-ranked owners on hover.
                const owner = controls.get(other)?.owner;
                // A reused owner later in the document may already point to a different ID.
                if (owner?.isConnected && (score ?? linkPlacementScore(link)) <= linkPlacementScore(owner)) {
                    const current = peerRefs?.has(owner) ? peerRefs.get(owner) : extractMediaReference(owner);
                    if (current && referenceKey(current) === key) continue;
                }
                other.remove();
            }
            const routing = resolveTypes(reference, link, links.length === 1 ? container : null);
            routing.owner = link;
            routing.container = container;
            if (isGoogle) {
                const heading = link.querySelector(HEADING) || link.closest(HEADING);
                routing.heading = textWithoutControls(heading || link).slice(0, 160);
            }
            const current = wrapper || createResultControl(key, target || findPlacementTarget(link, container));
            configureControl(current, reference, routing);
            googleOwners?.set(key, current);
        }
    }

    function knownContainer(element) {
        for (let current = element; current; current = current.parentElement) {
            if (knownContainers.has(current)) return current;
        }
    }

    let peerIndexCache;
    let peerIndexDirty = true;
    function processRoots(roots) {
        if (providerPage) {
            reconcileProviderPageControl();
            refreshLibraryStatus();
            return;
        }
        const containers = new Map();
        const rebuild = usePeers && peerIndexDirty;
        // Reuse parsed provider links only within this batch. Later mutations
        // may change titles or IDs without replacing the anchor.
        const peerRefs = rebuild ? new Map() : null;
        if (rebuild) {
            peerIndexCache = new Map();
            peerIndexDirty = false;
        }
        for (const root of roots) {
            const known = knownContainer(root);
            if (known) containers.set(known, null);
        }
        for (const root of rebuild ? [document] : roots) {
            for (const link of linksInContainer(root)) {
                const container = findResultContainer(link);
                if (container) {
                    // Reuse the full scan and give each link to its nearest card only.
                    if (root.contains(container)) {
                        if (!containers.get(container)) containers.set(container, []);
                        containers.get(container).push(link);
                    } else containers.set(container, null);
                }
                if (!rebuild || !link.matches(PEERS)) continue;
                const reference = extractMediaReference(link);
                peerRefs.set(link, reference);
                if (!reference?.type) continue;
                const title = comparableTitleForLink(link);
                if (!title || /^\d{4}$/.test(title)) continue;
                if (!peerIndexCache.has(title)) peerIndexCache.set(title, new Set());
                peerIndexCache.get(title).add(reference.type);
            }
        }
        if (isGoogle && googleHints === null && controls.size) {
            for (const group of controls.values()) {
                if (!group.needsHint || !group.root.isConnected) continue;
                if (group.container && !containers.has(group.container)) containers.set(group.container, null);
            }
        }
        if (!containers.size && controls.size === (shortcut ? 1 : 0)) {
            if (isGoogle) reconcileShortcut();
            return;
        }
        const googleOwners = isGoogle ? new Map() : null;
        // A full scan can swallow the queued root of a card that lost its last link.
        const fullScan = rebuild || roots.includes(document);
        if (googleOwners || fullScan) {
            const googleSearch = isGoogle && location.pathname === '/search';
            for (const [wrapper, { owner, container, pageLevel }] of controls) {
                if (pageLevel || !wrapper.isConnected) continue;
                if ((fullScan && !containers.has(container)) || !owner.matches(LINK_SELECTOR)
                    || (googleSearch ? owner.parentElement !== container : !container.contains(owner))) wrapper.remove();
                else googleOwners?.set(wrapper.dataset.mediaKey, wrapper);
            }
        }
        if (isGoogle) flipCache = new WeakMap();
        try {
            for (const [container, links] of containers) reconcileContainer(container, links, peerRefs, googleOwners);
        } finally {
            flipCache = null;
        }
        reconcileShortcut();
        refreshLibraryStatus();
    }

    let queuedRoots = new Set();
    function flushQueuedRoots() {
        const queued = queuedRoots;
        queuedRoots = new Set();
        processRoots([...queued].filter(root => {
            if (!root.isConnected) return false;
            for (let parent = root.parentNode; parent; parent = parent.parentNode) {
                if (queued.has(parent)) return false;
            }
            return true;
        }));
    }

    function queueRoot(root) {
        if (root?.nodeType !== 9 && !isElementNode(root)) return;
        const pending = queuedRoots.size;
        queuedRoots.add(root);
        if (pending) return;
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(flushQueuedRoots);
        } else {
            setTimeout(flushQueuedRoots, 16);
        }
    }

    const OWNED = `${CONTROL_SELECTOR}, #${PAGE_CONTROL_ID}, #mdblist-userscript-styles, #imdb-rs-details, #imdb-rs-settings`;
    function isOwnedNode(node) {
        const element = isElementNode(node) ? node : node?.parentElement;
        return Boolean(element?.closest(OWNED));
    }

    const PROVIDER_METADATA = 'h1, title, script[type="application/ld+json"]';
    function touchesSelector(node, selector) {
        return isElementNode(node) && (node.matches(selector) || Boolean(node.querySelector(selector)));
    }

    function handleMutations(mutations) {
        for (const mutation of mutations) {
            if (isOwnedNode(mutation.target)) continue;
            const changed = mutation.type === 'childList' ? [...mutation.addedNodes, ...mutation.removedNodes] : [];
            if (changed.length && changed.every(isOwnedNode)) {
                // If Google removes the panel, its owner would remain hidden.
                if (shortcut && !shortcut.host.isConnected) queueRoot(document);
                continue;
            }
            const target = isElementNode(mutation.target) ? mutation.target : mutation.target?.parentElement;
            if (providerPage) {
                if (location.href !== providerCache?.href || target?.closest?.(PROVIDER_METADATA)
                    || (mutation.attributeName === 'type' && target?.tagName === 'SCRIPT')
                    || changed.some(node => touchesSelector(node, PROVIDER_METADATA))) {
                    providerCache = null;
                    queueRoot(document);
                }
                continue;
            }
            if (mutation.type === 'attributes') {
                if (mutation.attributeName === 'role') {
                    if (mutation.oldValue !== 'heading' && target.getAttribute('role') !== 'heading') continue;
                    const link = target.closest('a[href]');
                    if (!link) continue;
                    if (link.matches(PEERS)) peerIndexDirty = true;
                    else if (!link.matches(LINK_SELECTOR)) googleHints = null;
                    queueRoot(link);
                    continue;
                }
                if (mutation.attributeName === 'itemtype') {
                    queueRoot(knownContainer(target));
                    continue;
                }
                if (!isAnchorNode(target)) continue;
                if (mutation.oldValue === target.getAttribute(mutation.attributeName)) continue;
                if (TVDB_IDS.includes(mutation.attributeName)) {
                    if (!target.matches(TVDB_LINK)) continue;
                    // A late ID can activate a legacy series link or split duplicate Google results.
                    peerIndexDirty = true;
                    queueRoot(target);
                    continue;
                }
                const wasMedia = mutation.attributeName === 'href' && /imdb\.com\/title\/|themoviedb\.org\/|thetvdb\.com\//.test(mutation.oldValue || '');
                const media = target.matches(LINK_SELECTOR);
                if (wasMedia && media) {
                    // Tracking parameters do not change the title, its type or its peers.
                    const old = extractMediaReference(target, mutation.oldValue);
                    const next = extractMediaReference(target);
                    if (old && next && referenceKey(old) === referenceKey(next)) continue;
                }
                if (googleHints && ((mutation.attributeName === 'href' && (target.matches(RESULT_LABELS)
                    || (wasMedia && target.hasAttribute('aria-label'))
                    || /wikipedia\.org\/wiki\/|tv\.apple\.com\//.test(mutation.oldValue || '')
                    || /\/search\?.*(?:\(|%28)/.test(mutation.oldValue || '')
                    || target.querySelector('h3, [role="heading"]')))
                    || (mutation.attributeName === 'aria-label' && target.matches(LINK_SELECTOR)))) {
                    googleHints = null;
                    queueRoot(target);
                }
                if (!media && !wasMedia) continue;
                if (mutation.attributeName === 'href') {
                    if (target.matches(PEERS) || /themoviedb\.org\/|thetvdb\.com\//.test(mutation.oldValue || '')) peerIndexDirty = true;
                    // A reused card can surrender ownership even to another media link.
                    if (isGoogle && wasMedia) queueRoot(document);
                }
                queueRoot(target);
                queueRoot(knownContainer(target));
                continue;
            }
            const heading = target?.closest?.(HEADING);
            const anchor = googleHints && target?.closest('a[href]');
            if (googleHints && ((heading?.closest('a[href]') && !heading.closest(LINK_SELECTOR))
                || (anchor && (googleHints.textLabels.has(anchor) || changed.some(node => touchesSelector(node, 'h3, [role="heading"]'))))
                || (hintCards.has(target?.closest(RESULT_CARD)) && (target.closest(SNIPPET)
                    || changed.some(node => touchesSelector(node, SNIPPET))))
                || changed.some(node => touchesSelector(node, RESULT_HINTS)))) {
                googleHints = null;
                queueRoot(target);
            }
            if (usePeers && (target?.closest?.(PEERS) || heading?.querySelector(PEERS) || changed.some(node => touchesSelector(node, PEERS)))) {
                peerIndexDirty = true;
                queueRoot(target);
            } else if (changed.some(node => touchesSelector(node, LINK_SELECTOR))) {
                queueRoot(target);
            } else if (isGoogle && location.pathname !== '/search' && changed.some(node => touchesSelector(node, HEADING))) {
                queueRoot(target?.closest(LINK_SELECTOR) || target);
            }
            // Restoring a duplicate's remaining owner needs a fresh candidate scan.
            if (isGoogle && mutation.removedNodes.length && [...mutation.removedNodes].some(node => touchesSelector(node, LINK_SELECTOR))) {
                queueRoot(document);
            }
            // A bare link under body doesn't make every text update on the page relevant.
            const known = knownContainer(target);
            if (!isGoogle || known !== document.body || target?.closest(LINK_SELECTOR)) queueRoot(known);
        }
    }

    processRoots([document]);

    // Mutation handling covers staged links, href changes, and provider metadata.
    // Tab/page restoration remains a recovery point without timed startup rescans.
    const reconcilePage = () => {
        // A title page opened in another tab may have confirmed an IMDb ID.
        if (!providerPage && knownTypes.size && loaderConfig.resetTitleCache) {
            loaderConfig.resetTitleCache();
            knownTypes.clear();
        }
        queueRoot(document);
    };
    const navigate = () => {
        providerCache = null;
        googleHints = null;
        peerIndexDirty = true;
        queueRoot(document);
    };
    globalThis.addEventListener?.('popstate', navigate);
    globalThis.addEventListener?.('hashchange', navigate);
    // Google also changes the submitted query without replacing the document.
    for (const name of providerPage || isGoogle ? ['pushState', 'replaceState'] : []) {
        const original = globalThis.history?.[name];
        if (typeof original !== 'function') continue;
        try {
            globalThis.history[name] = function (...args) {
                const before = location.href;
                const result = Reflect.apply(original, this, args);
                if (location.href !== before) navigate();
                return result;
            };
        } catch { /* Provider metadata mutations also cover navigation. */ }
    }
    globalThis.addEventListener?.('pageshow', reconcilePage);
    globalThis.addEventListener?.('focus', reconcilePage);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) reconcilePage();
    });

    new MutationObserver(handleMutations).observe(document.documentElement, {
        attributes: true,
        attributeFilter: providerPage ? ['type'] : ['href', 'aria-label', 'title', 'itemtype', ...TVDB_IDS, ...(isGoogle ? ['role'] : [])],
        attributeOldValue: !providerPage,
        characterData: true,
        childList: true,
        subtree: true
    });
    globalThis[INSTANCE_KEY] = Object.freeze({ version: CORE_VERSION, refreshLibraryStatus() {
        // Detach older reads; their completion must not publish or clear newer work.
        libraryGeneration++;
        librarySnapshots.clear();
        libraryInFlight.clear();
        refreshLibraryStatus(true);
    } });
})();
