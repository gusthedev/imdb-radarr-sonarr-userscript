// ==UserScript==
// @name         IMDb to Radarr/Sonarr (Shared Core)
// @namespace    shared.imdb.radarr.sonarr
// @version      5.8.6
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

    const CORE_VERSION = '5.8.6';
    const INSTANCE_KEY = Symbol.for('shared.imdb.radarr.sonarr.instance');
    if (globalThis[INSTANCE_KEY]) return;

    // Existing loaders evaluate this core directly, bypassing @exclude metadata.
    // Mark an intentional no-op as initialized so they never restore an older,
    // active core on these sites. Do not touch the DOM or navigation APIs.
    if (['x.com', 'twitter.com'].some(domain => isDomainOrSubdomain(location.hostname, domain))) {
        globalThis[INSTANCE_KEY] = Object.freeze({ version: CORE_VERSION, disabled: true });
        return;
    }

    const loaderConfig = typeof globalThis.IMDB_RS_CONFIG === 'object' && globalThis.IMDB_RS_CONFIG
        ? globalThis.IMDB_RS_CONFIG
        : null;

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

    function isDomainOrSubdomain(hostname, domain) {
        const normalizedHostname = normalizeHostname(hostname);
        const normalizedDomain = normalizeHostname(domain);
        return Boolean(normalizedDomain)
            && (normalizedHostname === normalizedDomain || normalizedHostname.endsWith(`.${normalizedDomain}`));
    }

    let config;
    try {
        if (!loaderConfig) throw new Error('Install this script through its configured loader.');
        config = Object.freeze({
            sonarrBaseUrl: normalizeBaseUrl(loaderConfig.sonarrBaseUrl, 'Sonarr URL'),
            radarrBaseUrl: normalizeBaseUrl(loaderConfig.radarrBaseUrl, 'Radarr URL'),
            ambiguousImdbBehavior: ['both', 'radarr', 'sonarr'].includes(loaderConfig.ambiguousImdbBehavior)
                ? loaderConfig.ambiguousImdbBehavior
                : 'both',
            excludedDomains: Array.isArray(loaderConfig.excludedDomains)
                ? loaderConfig.excludedDomains.map(normalizeHostname).filter(Boolean)
                : []
        });
    } catch (error) {
        console.error('[IMDb to Radarr/Sonarr] Invalid loader configuration.', error);
        return;
    }

    const pageHostname = normalizeHostname(location.hostname);
    if (config.excludedDomains.some(domain => isDomainOrSubdomain(pageHostname, domain))) {
        // A deliberate skip must not trigger rollback in an older loader.
        globalThis[INSTANCE_KEY] = Object.freeze({ version: CORE_VERSION, disabled: true });
        return;
    }

    const providerPage = isMediaProviderDomain(pageHostname);
    // Inline controls only run off-provider, where title links include a provider host.
    const LINK_SELECTOR = 'a[href*="imdb.com/title/"], a[href*="themoviedb.org/"], a[href*="thetvdb.com/"]';
    const TITLE_HINTS = 'a[href*="wikipedia.org/wiki/"], a[href*="tv.apple.com/"]';
    const PEERS = 'a[href*="themoviedb.org/"], a[href*="thetvdb.com/"]';
    const CONTROL_SELECTOR = '.mdblist-link-wrap[data-imdb-rs-control="true"]';
    const PAGE_CONTROL_ID = 'imdb-rs-page-control';
    const HEADING = 'h1, h2, h3, h4, [role="heading"]';
    const isGoogle = /(^|\.)google\.[a-z.]+$/.test(pageHostname);
    const isDuckDuckGo = isDomainOrSubdomain(pageHostname, 'duckduckgo.com');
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
    function isDocumentNode(value) {
        return Boolean(value) && value.nodeType === 9;
    }

    function isElementNode(value) {
        return Boolean(value) && value.nodeType === 1
            && typeof value.querySelectorAll === 'function';
    }

    function isAnchorNode(value) {
        return isElementNode(value) && String(value.tagName || '').toUpperCase() === 'A';
    }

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
        if (!element.querySelector?.(CONTROL_SELECTOR)) return String(element.textContent || element.innerText || '').trim();
        // Walk text while skipping our controls; avoid cloning entire result cards.
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
            acceptNode: node => node.nodeType === 3 ? NodeFilter.FILTER_ACCEPT
                : node.matches(CONTROL_SELECTOR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
        });
        let text = '', node;
        while ((node = walker.nextNode())) text += node.textContent;
        return text.trim();
    }

    function titleFromTVDBLink(link, slug) {
        const heading = textWithoutControls(link.querySelector?.(HEADING));
        const firstLine = (heading || textWithoutControls(link)).split(/\n/)[0]
            .replace(/\s*[-–—|]\s*thetvdb(?:\.com)?\s*$/i, '').trim();
        if (firstLine && !/^(?:https?:\/\/|(?:the)?tvdb(?:\.com)?(?:$|\s*(?:[›>]|movie id\b)))/i.test(firstLine)) {
            return firstLine;
        }
        return /^\d+$/.test(slug) ? '' : decodeURIComponent(slug).replace(/[-_]+/g, ' ').trim();
    }

    function searchParamCaseInsensitive(url, name) {
        const expectedName = String(name).toLowerCase();
        for (const [key, value] of url.searchParams) {
            if (key.toLowerCase() === expectedName) return value;
        }
        return '';
    }

    function numericTVDBId(url, link, slug = '') {
        return [
            searchParamCaseInsensitive(url, 'id'),
            searchParamCaseInsensitive(url, 'seriesid'),
            link?.dataset?.tvdbId,
            link?.dataset?.seriesId,
            /^\d+$/.test(slug) ? slug : ''
        ].find(value => /^\d+$/.test(String(value || ''))) || '';
    }

    function extractMediaReference(link) {
        try {
            const url = new URL(link.href, location.href);
            const hostname = url.hostname.toLowerCase();

            if (/(^|\.)imdb\.com$/i.test(hostname)) {
                const id = url.pathname.match(/^\/title\/(tt\d+)\/?$/i)?.[1];
                return id ? { source: 'imdb', id, type: null, term: `imdb:${id}` } : null;
            }

            if (/(^|\.)themoviedb\.org$/i.test(hostname)) {
                const match = url.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(movie|tv)\/(\d+)(?:-[^/]+)?\/?$/i);
                if (!match) return null;
                const type = match[1].toLowerCase() === 'tv' ? 'tv' : 'movie';
                return { source: 'tmdb', id: match[2], type, term: `tmdb:${match[2]}` };
            }

            if (/(^|\.)thetvdb\.com$/i.test(hostname)) {
                const path = url.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(movies|series)\/([^/?#]+)\/?$/i);
                const legacyPath = /^(?:\/|\/index\.php)$/i.test(url.pathname)
                    && searchParamCaseInsensitive(url, 'tab').toLowerCase() === 'series';
                if (!path && !legacyPath) return null;
                const slug = path?.[2] || '';
                const type = path?.[1].toLowerCase() === 'movies' ? 'movie' : 'tv';
                // Radarr needs a title even on numeric TVDB movie paths.
                const id = type === 'tv' && numericTVDBId(url, link, slug);
                if (id) return { source: 'tvdb', id: String(id), type, term: `tvdb:${id}` };
                if (legacyPath) return null;
                const title = titleFromTVDBLink(link, slug);
                return title ? { source: 'tvdb', id: slug, type, term: title } : null;
            }

            return null;
        } catch {
            return null;
        }
    }

    function isMediaProviderDomain(hostname) {
        return ['imdb.com', 'themoviedb.org', 'thetvdb.com']
            .some(domain => isDomainOrSubdomain(hostname, domain));
    }

    function mediaTypeFromStructuredTypes(types) {
        const normalized = new Set((Array.isArray(types) ? types : [types])
            .flat(Infinity)
            .map(value => String(value || '').toLowerCase()));
        if (['tvseries', 'tvminiseries', 'tvseason', 'tvepisode']
            .some(type => normalized.has(type))) return 'tv';
        if (['movie', 'film', 'tvmovie'].some(type => normalized.has(type))) return 'movie';
        return null;
    }

    function structuredDataTypes(root = document, href = location.href, current = extractMediaReference({ href })) {
        if (current?.source !== 'imdb') return [];
        const direct = [], matched = [];
        function imdbId(value) {
            const identity = typeof value === 'string' ? value : value?.url || value?.['@id'];
            if (typeof identity !== 'string') return null;
            try {
                const ref = extractMediaReference({ href: new URL(identity, href).href });
                return ref?.source === 'imdb' ? ref.id : null;
            } catch { return null; }
        }
        const inspect = (value, topLevel = false) => {
            if (!value || typeof value !== 'object') return;
            if (Array.isArray(value)) { value.forEach(item => inspect(item, topLevel)); return; }
            const types = [value['@type']].flat().filter(Boolean);
            if (mediaTypeFromStructuredTypes(types)) {
                const record = { types, series: imdbId(value.partOfSeries) || imdbId(value.partOfSeason?.partOfSeries) };
                if (imdbId(value) === current.id) matched.push(record);
                else if (topLevel && !value.url && !value['@id']) direct.push(record);
            }
            if (value['@graph']) inspect(value['@graph'], false);
            if (value.mainEntity) inspect(value.mainEntity, true);
        };
        for (const script of root.querySelectorAll?.('script[type="application/ld+json"]') || []) {
            try { inspect(JSON.parse(script.textContent || ''), true); } catch { /* Incomplete hydration. */ }
        }
        return matched.length ? matched : direct;
    }

    let providerCache = null;
    let providerDirty = true;
    function invalidateProvider() { providerDirty = true; }

    function extractPageReference(href, title = '', structuredTypes = []) {
        const reference = extractMediaReference({ href, textContent: title });
        if (!reference || reference.source !== 'imdb') return reference;
        return { ...reference, type: mediaTypeFromStructuredTypes(structuredTypes) };
    }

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
        if (!providerDirty && providerCache?.href === location.href) return providerCache.reference;
        const title = textWithoutControls(document.querySelector?.('h1')) || document.title || '';
        let reference = extractPageReference(location.href, title);
        if (reference?.source === 'imdb') {
            const records = structuredDataTypes(document, location.href, reference);
            const types = new Set(records.map(record => mediaTypeFromStructuredTypes(record.types)));
            const child = records.find(record => record.types.some(t => /^tv(?:episode|season)$/i.test(t)));
            if (child) {
                // An episode's IMDb ID cannot identify the whole series in Sonarr.
                reference = child.series && child.series !== reference.id
                    ? { source: 'imdb', id: child.series, term: `imdb:${child.series}`, type: 'tv', parent: true }
                    : null;
            } else if (types.size === 1) {
                reference.type = [...types][0];
            } else if (!types.size) {
                reference.hint = titleType(document.title);
            }
            if (reference?.type && reference.type !== knownType(reference.id)) {
                knownTypes.set(reference.id, reference.type);
                try { loaderConfig.rememberTitleType?.(reference.id, reference.type); } catch { /* Optional. */ }
            }
        }
        providerCache = { href: location.href, reference };
        providerDirty = false;
        return reference;
    }

    function hasTVEvidence(text) {
        return TV_PATTERNS.some(pattern => pattern.test(text || ''));
    }

    function findResultContainer(link) {
        if (isGoogle) {
            let node = link.parentElement;
            for (let depth = 0; node && depth < 10; depth++, node = node.parentElement) {
                if (node.querySelector('h3, [role="heading"]')) return node;
            }
            return null;
        }
        if (isDuckDuckGo) return link.closest('[data-testid="result"], article, .result');
        if (isDomainOrSubdomain(pageHostname, 'reddit.com')) {
            return link.closest('shreddit-post, article, div[data-testid="post-container"], div[data-click-id="text"]');
        }
        return link.closest('article, li, [role="article"], [role="listitem"]') || link.parentElement;
    }

    function titleType(text) {
        if (/\b(?:tv\s+movie|feature film|motion picture)\b|[([]\s*(?:\d{4}\s+)?(?:movie|film|filme|pel[ií]cula)\b/iu.test(text)) return 'movie';
        return hasTVEvidence(text) ? 'tv' : null;
    }

    function typeForLink(link, container) {
        const heading = link.querySelector(HEADING);
        const local = titleType(textWithoutControls(heading))
            || titleType(link.getAttribute('aria-label') || '') || titleType(link.title)
            || titleType(textWithoutControls(link));
        if (local) return local;
        // Only consider labels attached to this title, never a plot synopsis or another title.
        if (container.querySelectorAll(LINK_SELECTOR).length !== 1) return null;
        const schema = link.getAttribute('itemtype') || container.getAttribute('itemtype') || '';
        const kind = schema.match(/^https?:\/\/schema\.org\/(Movie|TVSeries|TVMiniSeries)\/?$/i)?.[1];
        if (kind) return mediaTypeFromStructuredTypes(kind);
        for (const node of container.childNodes) {
            if (node === link || node.contains(link) || node.matches?.(CONTROL_SELECTOR)) continue;
            const label = node.textContent?.trim();
            if (!label || label.length > 48) continue;
            if (/^(?:\d{1,3}\s+)?(?:seasons?|episodes?)(?:\s+\d{1,3})?$/i.test(label)) return 'tv';
            const match = label.match(/^[·|(\s]*(?:\d{4}\s*[·|–-]?\s*)?(movie|film|filme|pel[ií]cula|tv movie|tv (?:mini[- ]?series|series|show)|limited series|mini[- ]?series|s[eé]rie de tv)\s*(?:[·|–-]?\s*\d{4})?[)\s]*$/iu);
            if (match) return titleType(`(${match[1]})`);
        }
        return null;
    }

    function serviceTypes(reference, tvEvidence = false, ambiguousBehavior = config?.ambiguousImdbBehavior || 'both') {
        if (reference.type === 'tv') return ['tv'];
        if (reference.type === 'movie') return ['movie'];
        if (tvEvidence || ambiguousBehavior === 'sonarr') return ['tv'];
        if (ambiguousBehavior === 'radarr') return ['movie'];
        return ['movie', 'tv'];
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
        return normalizeComparableTitle(textWithoutControls(link.querySelector?.(HEADING) || link));
    }

    function buildExplicitPeerIndex(links = document.querySelectorAll(LINK_SELECTOR)) {
        const index = new Map();
        for (const candidate of links) {
            if (!isAnchorNode(candidate) || (candidate.matches && !candidate.matches(PEERS))) continue;
            const reference = extractMediaReference(candidate);
            if (!reference?.type) continue;
            const title = comparableTitleForLink(candidate);
            if (!title || /^\d{4}$/.test(title)) continue;
            if (!index.has(title)) index.set(title, new Set());
            index.get(title).add(reference.type);
        }
        return index;
    }

    function resolveTypes(reference, link, container, peerIndex) {
        if (reference.type) return { types: [reference.type], check: [reference.type] };
        const known = knownType(reference.id);
        if (known) return { types: [known], check: [known], reason: 'Confirmed on IMDb' };
        const explicit = reference.hint || (link && typeForLink(link, container));
        if (explicit) return { types: [explicit], check: [explicit], reason: 'Type in the title or its label' };
        const peers = link && peerIndex?.get(comparableTitleForLink(link));
        // A peer is only a hint. Check both cached libraries for an exact IMDb match.
        if (peers?.size === 1) return { types: [...peers], check: services, reason: 'Matching result title · check the year' };
        return { types: serviceTypes(reference), check: services, reason: 'Type uncertain · choose movie or series' };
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

    function controlSignature(key, reference, types) {
        return JSON.stringify({ key, term: reference.term, types });
    }

    const controlState = new WeakMap();
    const knownContainers = new WeakSet();

    // A placement check and its search scope often inspect the same header.
    let flipCache;
    function isVerticallyFlipped(element) {
        if (!flipCache) return readFlip(element);
        if (!flipCache.has(element)) flipCache.set(element, readFlip(element));
        return flipCache.get(element);
    }

    function readFlip(element) {
        if (!element) return false;
        let transform = element.style?.transform || '';
        try {
            if (typeof globalThis.getComputedStyle === 'function') {
                transform = globalThis.getComputedStyle(element).transform || transform;
            }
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
        if (isGoogle && link.querySelector?.(HEADING)) {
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

    function isCurrentPlacement(wrapper, link, container) {
        const target = findPlacementTarget(link, container);
        if (wrapper.previousElementSibling === target) return true;
        // Google inserts temporary hover/menu siblings between a result link
        // and our control. Treat the placement as stable while both remain in
        // order under the same parent; otherwise every hover removes and then
        // recreates the button.
        return isGoogle
            && wrapper.parentElement === target.parentElement
            && Boolean(target.compareDocumentPosition?.(wrapper) & 4);
    }

    function rememberControl(wrapper, link, container, signature) {
        wrapper.dataset.ownerHref = link.href;
        wrapper.dataset.signature = signature;
        controlState.set(wrapper, {
            container,
            owner: link,
            ownerHref: link.href,
            signature
        });
    }

    function hasMatchingControlMetadata(wrapper, link, signature) {
        const state = controlState.get(wrapper);
        const ownerHref = wrapper.dataset.ownerHref || state?.ownerHref || '';
        const storedSignature = wrapper.dataset.signature || state?.signature || '';
        return ownerHref === link.href && storedSignature === signature;
    }

    function createResultControl(reference, link, container) {
        addStyles();
        const wrapper = document.createElement('span');
        wrapper.className = 'mdblist-link-wrap';
        wrapper.dataset.imdbRsControl = 'true';
        wrapper.dataset.mediaKey = referenceKey(reference);
        findPlacementTarget(link, container).insertAdjacentElement('afterend', wrapper);
        return wrapper;
    }

    const librarySnapshots = new Map();
    const libraryInFlight = new Map();
    let libraryGeneration = 0;
    const controls = new Map();

    function indexLibraryItems(rows = []) {
        const items = new Map();
        for (const row of rows) {
            for (const source of ['imdb', 'tmdb', 'tvdb']) {
                const id = row[source + 'Id'];
                const key = `${source}:${id}`;
                if (id && !items.has(key)) items.set(key, row);
            }
        }
        return items;
    }

    const serviceNames = { movie: 'Radarr', tv: 'Sonarr' };
    const providerNames = { imdb: 'IMDb', tmdb: 'TMDB', tvdb: 'TVDB', search: 'Title search' };
    const services = ['movie', 'tv'];
    function exactId(reference) {
        if (reference.source === 'imdb') return true;
        const numericId = reference.source === 'tmdb' || (reference.source === 'tvdb' && reference.type === 'tv');
        return numericId && /^\d+$/.test(reference.id);
    }

    function match(reference, type) {
        return exactId(reference) && librarySnapshots.get(type)?.items?.get(`${reference.source}:${reference.id}`);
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
        const label = item ? `✓ In ${service}` : pageLevel ? `${exactId(reference) ? 'Add to' : 'Search'} ${service}` : service;
        let status;
        if (item) status = `${item.monitored ? 'Monitored' : 'Unmonitored'} · ${item.hasFile ? 'Files available' : 'No files yet'}`;
        else if (!exactId(reference)) status = 'Title search · Library status needs an exact ID';
        else if (state === 'ready') status = 'Not in library';
        else if (state === 'unavailable') status = 'Library status unavailable';
        else if (state === 'unconfigured' || !loaderConfig.readLibrary) status = 'Library status not configured';
        else status = 'Checking library…';
        const action = item?.titleSlug ? 'Open title' : 'Search';
        const hint = `${item ? 'Already in' : 'Show this title in'} ${service} · ${status} · ${action}`;
        return { label, hint, status, item, action };
    }

    function openTitle(reference, type) {
        const base = type === 'tv' ? config.sonarrBaseUrl : config.radarrBaseUrl;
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
            handler(button);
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
        const previous = [...root.children].filter(child => child !== more && child.matches('.mdblist-btn'));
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
        const changedHeading = isGoogle && !pageLevel && group.heading !== routing.heading;
        Object.assign(group, { reference, ...routing });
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
        return details?.group === group && !group.reference.type ? services : group.check;
    }

    function refreshLibraryStatus(force = false) {
        const types = new Set();
        for (const [root, group] of controls) {
            if (!root.isConnected) {
                if (details?.group === group) details.dialog.close();
                controls.delete(root);
                continue;
            }
            if (force) renderControl(group);
            if (!exactId(group.reference)) continue;
            for (const type of servicesToCheck(group)) types.add(type);
        }
        if (force) reconcileLibraryShortcut();
        if (typeof loaderConfig.readLibrary !== 'function') return;
        for (const type of types) {
            if (libraryInFlight.has(type)) continue;
            const snapshot = librarySnapshots.get(type);
            const ttl = snapshot?.state === 'ready' ? 5 * 60_000 : 60_000;
            if (snapshot && Date.now() - snapshot.at < ttl) continue;
            const generation = libraryGeneration;
            const request = Promise.resolve().then(() => {
                if (generation === libraryGeneration) return loaderConfig.readLibrary(type);
            });
            libraryInFlight.set(type, request);
            request.catch(() => ({ state: 'unavailable' })).then(result => {
                if (generation !== libraryGeneration) return;
                libraryInFlight.delete(type);
                const ready = result?.state === 'ready' && Array.isArray(result.rows);
                librarySnapshots.set(type, {
                    state: ready ? 'ready' : result?.state === 'unconfigured' ? 'unconfigured' : 'unavailable',
                    at: ready && Number.isFinite(result.at) ? result.at : Date.now(),
                    items: ready ? indexLibraryItems(result.rows) : null
                });
                for (const [root, group] of controls) {
                    if (!root.isConnected) {
                        if (details?.group === group) details.dialog.close();
                        controls.delete(root);
                    } else if (servicesToCheck(group).includes(type)
                        || (group.reference.source === 'imdb' && match(group.reference, type))) renderControl(group);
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
        const link = controlState.get(group.root)?.owner;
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
        if (loaderConfig.configureLibrary && ['127.0.0.1', 'localhost', '[::1]'].includes(pageHostname)) {
            append(footer, 'button', 'Configure library status').onclick = e => {
                if (e.isTrusted) loaderConfig.configureLibrary();
            };
        }
        if (loaderConfig.refreshLibrary && exactId(reference)) {
            append(footer, 'button', 'Refresh status').onclick = e => {
                if (e.isTrusted) loaderConfig.refreshLibrary();
            };
        }
        if (loaderConfig.checkForUpdate) {
            append(footer, 'button', 'Check for updates').onclick = e => {
                if (e.isTrusted) loaderConfig.checkForUpdate();
            };
        }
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
            host.dataset.google = 'true';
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
        const routing = resolveTypes(reference);
        const signature = controlSignature(referenceKey(reference), reference, routing.types);
        if (host.dataset.signature === signature) return;
        if (details?.group.root === control) details.dialog.close();
        host.dataset.signature = signature;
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
        if (name === term) return true;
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
            const title = exactId(reference) ? providerNames[reference.source] + ' · ' + reference.id : reference.term;
            return { group, types, title, rank: -1 };
        }
        const { title, name, year } = group.searchTitle;
        const wanted = intent.words === name ? null : intent.words.match(/\b(?:19|20)\d{2}\b/)?.[0];
        const term = wanted ? intent.words.replace(wanted, '').trim().replace(/ +/g, ' ') : intent.words;
        const item = types.some(type => match(reference, type));
        // Prefer a complete title, then reordered words or a title with an extra actor name.
        let rank = term === name ? 12 : matchesTitleWords(name, term) ? 8
            : (' ' + term + ' ').includes(' ' + name + ' ') ? 4 + name.length / term.length : 0;
        if (wanted && year) rank += wanted === year ? 2 : -2;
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
        if (isDomainOrSubdomain(url.hostname, 'wikipedia.org')) {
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

    // Read a bounded set of result labels once. Never read the whole page's
    // innerText or initiate a lookup just to classify a title.
    const RESULT_LABELS = TITLE_HINTS + ', a[href*="imdb.com/title/"][aria-label]';
    const RESULT_HINTS = RESULT_LABELS + ', a[href] h3, a[href] [role="heading"]';
    let googleHints, hintSnippets;
    function resultHints() {
        if (googleHints) return googleHints;
        const hints = [];
        hintSnippets = new WeakSet();
        const results = document.querySelectorAll(RESULT_HINTS);
        for (let i = 0; i < Math.min(results.length, 40); i++) {
            const node = results[i];
            if (isAnchorNode(node)) {
                if (node.matches(TITLE_HINTS)) {
                    const typed = typedTitle(node);
                    if (typed) hints.push({ ...typed, name: normalizeComparableTitle(typed.title) });
                } else {
                    const type = titleType(node.getAttribute('aria-label') || '');
                    const ref = type && extractMediaReference(node);
                    if (ref?.source === 'imdb') hints.push({ id: ref.id, type });
                }
                continue;
            }
            const link = node.closest('a[href]');
            if (!link?.hostname || link.matches(LINK_SELECTOR + ', ' + TITLE_HINTS)) continue;
            const heading = node.textContent.slice(0, 180);
            const card = link.closest('article, [data-sokoban-container], .MjjYud, .g');
            const snippet = card?.querySelector(HEADING) === node && card.querySelector('[data-sncf], .VwiC3b, p');
            if (snippet) hintSnippets.add(snippet);
            const text = heading + ' ' + (snippet ? snippet.textContent.slice(0, 360) : '');
            const movie = /\b(?:movies?|films?)\b/i.test(text);
            const tv = /\b(?:episodes?|seasons?|tv series|tv show)\b/i.test(text);
            if (movie === tv) continue;
            const name = normalizeComparableTitle(heading.split(/\s*[:|–—(]|\s+-\s+/)[0].replace(/^watch\s+/i, ''));
            const year = heading.match(/\b(?:19|20)\d{2}\b/)?.[0];
            hints.push({ name, year, type: movie ? 'movie' : 'tv', host: link.hostname.replace(/^www\./, '') });
        }
        googleHints = hints;
        return hints;
    }

    function googleTypeHint(group) {
        const intent = searchIntent();
        if (!intent?.general) return null;
        const { name, year } = group.searchTitle;
        const labels = new Set(), votes = { movie: new Set(), tv: new Set() };
        for (const hint of resultHints()) {
            if (hint.id) {
                if (hint.id === group.reference.id) labels.add(hint.type);
                continue;
            }
            if (hint.name !== name || (year && hint.year && hint.year !== year)) continue;
            if (hint.host) votes[hint.type].add(hint.host);
            else labels.add(hint.type);
        }
        if (labels.size === 1) return { type: [...labels][0], reason: 'Matching title or IMDb label on Google' };
        if (labels.size > 1 || (votes.movie.size && votes.tv.size)) return null;
        for (const type of services) {
            if (votes[type].size >= 2) return { type, reason: 'Multiple results agree on the title type' };
        }
        if (intent.type && matchesSearchTitle(intent.words, name, year)) {
            return { type: intent.type, reason: 'Type in your Google search' };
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
        const hint = resultHints().find(h => h.title && h.type === type && matchesSearchTitle(words, h.name, h.year));
        if (!hint) return null;
        const title = words === hint.name ? hint.title : `${hint.title} (${hint.year})`;
        const reference = { source: 'search', id: hint.title, type, term: hint.title };
        return { title, group: { reference, types: [type], check: [], reason: 'Title and type match your Google search' } };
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
            const previous = releases.get(identity);
            if (!previous || (c.item && !previous.item)) releases.set(identity, c);
            else if (previous.group.reference.source === ref.source) releases.set(referenceKey(ref), c);
        }
        const choices = new Map([...releases.values()].map(c => [referenceKey(c.group.reference), c]));
        shortcut ??= createShortcut(intent.query);
        const { picker, title, root } = shortcut;
        const current = choices.get(shortcut.selected) || choices.values().next().value;
        const { group } = current;
        const options = [...choices].map(([key, c]) => [key, c.title]);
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
        const links = [];
        if (container.matches?.(LINK_SELECTOR)) links.push(container);
        links.push(...container.querySelectorAll(LINK_SELECTOR));
        return links;
    }

    function reconcileContainer(container, peerIndex, googleOwners) {
        if (!isElementNode(container) || !container.isConnected) return;
        knownContainers.add(container);

        const groups = new Map();
        for (const link of linksInContainer(container)) {
            if (!isAnchorNode(link)) continue;
            const reference = extractMediaReference(link);
            if (!reference) continue;
            const key = referenceKey(reference);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push({ link, reference });
        }

        // Treat matching controls as shared DOM state, not as private state owned by
        // this particular evaluation. This lets a second loader/core evaluation
        // adopt the existing control instead of creating an identical neighbor.
        // A transformed Google header can force controls outside the result
        // container, so controlSearchScope may cover several neighboring cards.
        // Keep each control owned by the container that created it; otherwise
        // duplicate links for the same title repeatedly steal and relocate one
        // another's button as Google updates or hovers those cards.
        const managedControls = Array.from(controlSearchScope(container).querySelectorAll(CONTROL_SELECTOR))
            .filter(wrapper => {
                const state = controlState.get(wrapper);
                return state ? state.container === container : container.contains(wrapper);
            });
        const controlsByKey = new Map();
        for (const wrapper of managedControls) {
            const key = wrapper.dataset.mediaKey || '';
            if (!controlsByKey.has(key)) controlsByKey.set(key, []);
            controlsByKey.get(key).push(wrapper);
        }

        for (const wrapper of managedControls) {
            if (!groups.has(wrapper.dataset.mediaKey || '')) wrapper.remove();
        }

        for (const [key, candidates] of groups) {
            const preferred = candidates.reduce((best, candidate) =>
                linkPlacementScore(candidate.link) > linkPlacementScore(best.link) ? candidate : best
            );
            const routing = resolveTypes(preferred.reference, preferred.link, container, peerIndex);
            const signature = controlSignature(key, preferred.reference, routing.types);
            const existing = controlsByKey.get(key) || [];
            let current = existing.find(wrapper => controls.has(wrapper) &&
                isCurrentPlacement(wrapper, preferred.link, container));
            for (const wrapper of existing) {
                if (wrapper !== current) wrapper.remove();
            }
            const other = googleOwners?.get(key);
            if (!current && other?.isConnected && controlState.get(other)?.container !== container) {
                const owner = controlState.get(other)?.owner;
                // AI Overview citations can precede the real title result.
                // Let the stronger result claim the one control, but keep
                // equal-ranked owners stable across rescans and hover updates.
                if (owner?.isConnected && linkPlacementScore(preferred.link) <= linkPlacementScore(owner)) continue;
                other.remove();
            }
            if (!current) current = createResultControl(preferred.reference, preferred.link, container);
            if (!hasMatchingControlMetadata(current, preferred.link, signature) ||
                controlState.get(current)?.owner !== preferred.link) {
                rememberControl(current, preferred.link, container, signature);
            }
            if (isGoogle) {
                const link = preferred.link;
                const heading = link.querySelector(HEADING) || link.closest(HEADING);
                routing.heading = textWithoutControls(heading || link).slice(0, 160);
            }
            configureControl(current, preferred.reference, routing);
            googleOwners?.set(key, current);
        }
    }

    function knownContainer(element) {
        for (let current = element; current; current = current.parentElement) {
            if (knownContainers.has(current)) return current;
        }
    }

    function collectContainers(root, containers, links = linksInContainer(root)) {
        const known = knownContainer(root);
        if (known) containers.add(known);
        for (const link of links) {
            if (!isAnchorNode(link)) continue;
            const container = findResultContainer(link);
            if (container) containers.add(container);
        }
    }

    let peerIndexCache = null;
    let peerIndexDirty = true;
    function processRoots(roots) {
        if (providerPage) {
            reconcileProviderPageControl();
            refreshLibraryStatus();
            return;
        }
        const containers = new Set();
        if (usePeers && peerIndexDirty) {
            // Share the candidate scan, including when the last peer was removed.
            const links = document.querySelectorAll(LINK_SELECTOR);
            peerIndexCache = buildExplicitPeerIndex(links);
            peerIndexDirty = false;
            collectContainers(document, containers, links);
            for (const root of roots) {
                const known = knownContainer(root);
                if (known) containers.add(known);
            }
        } else {
            for (const root of roots) collectContainers(root, containers);
        }
        if (isGoogle && googleHints === null && controls.size) {
            for (const group of controls.values()) {
                if (!group.needsHint || !group.root.isConnected) continue;
                const container = controlState.get(group.root)?.container;
                if (container) containers.add(container);
            }
        }
        if (!containers.size && controls.size === (shortcut ? 1 : 0)) {
            if (isGoogle) reconcileShortcut();
            return;
        }
        const googleOwners = isGoogle ? new Map() : null;
        if (googleOwners) {
            for (const wrapper of document.querySelectorAll(CONTROL_SELECTOR)) {
                const owner = controlState.get(wrapper)?.owner;
                if (owner?.isConnected && owner.matches(LINK_SELECTOR)) googleOwners.set(wrapper.dataset.mediaKey, wrapper);
                else wrapper.remove();
            }
        }
        if (isGoogle) flipCache = new WeakMap();
        try {
            for (const container of containers) reconcileContainer(container, peerIndexCache, googleOwners);
        } finally {
            flipCache = null;
        }
        reconcileShortcut();
        refreshLibraryStatus();
    }

    let queuedRoots = new Set();
    let flushScheduled = false;

    function flushQueuedRoots() {
        flushScheduled = false;
        const roots = Array.from(queuedRoots).filter(root =>
            isDocumentNode(root) || (isElementNode(root) && root.isConnected)
        );
        const queued = queuedRoots;
        queuedRoots = new Set();
        const outermostRoots = roots.filter(root => {
            for (let parent = root.parentNode; parent; parent = parent.parentNode) {
                if (queued.has(parent)) return false;
            }
            return true;
        });
        processRoots(outermostRoots);
    }

    function queueRoot(root) {
        if (!(isDocumentNode(root) || isElementNode(root))) return;
        queuedRoots.add(root);
        if (flushScheduled) return;
        flushScheduled = true;
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(flushQueuedRoots);
        } else {
            setTimeout(flushQueuedRoots, 16);
        }
    }

    function queueContainingKnownContainer(element) {
        queueRoot(knownContainer(element));
    }

    function isOwnedNode(node) {
        const element = isElementNode(node) ? node : node?.parentElement;
        return Boolean(element?.closest?.(`${CONTROL_SELECTOR}, #${PAGE_CONTROL_ID}, #mdblist-userscript-styles, #imdb-rs-details`));
    }

    const PROVIDER_METADATA = 'h1, title, script[type="application/ld+json"]';
    function touchesSelector(node, selector) {
        const element = isElementNode(node) ? node : node?.parentElement;
        return Boolean(element?.matches?.(selector) || element?.querySelector?.(selector));
    }

    function handleMutations(mutations) {
        for (const mutation of mutations) {
            if (isOwnedNode(mutation.target)) continue;
            const changed = [...(mutation.addedNodes || []), ...(mutation.removedNodes || [])];
            if (mutation.type === 'childList' && changed.length && changed.every(isOwnedNode)) continue;
            if (providerPage) {
                const target = isElementNode(mutation.target) ? mutation.target : mutation.target?.parentElement;
                if (location.href !== providerCache?.href || target?.closest?.(PROVIDER_METADATA)
                    || changed.some(node => touchesSelector(node, PROVIDER_METADATA))) {
                    invalidateProvider();
                    queueRoot(document);
                }
                continue;
            }
            const target = isElementNode(mutation.target) ? mutation.target : mutation.target?.parentElement;
            if (mutation.type === 'attributes') {
                if (mutation.attributeName === 'itemtype') {
                    queueContainingKnownContainer(target);
                    continue;
                }
                if (!isAnchorNode(target)) continue;
                if (googleHints && ((mutation.attributeName === 'href' && (target.matches(RESULT_LABELS)
                    || /wikipedia\.org\/wiki\/|tv\.apple\.com\//.test(mutation.oldValue || '')))
                    || (mutation.attributeName === 'aria-label' && target.matches(LINK_SELECTOR)))) {
                    googleHints = null;
                    queueRoot(target);
                }
                const wasMedia = mutation.attributeName === 'href' && /imdb\.com\/title\/|themoviedb\.org\/|thetvdb\.com\//.test(mutation.oldValue || '');
                if (!target.matches(LINK_SELECTOR) && !wasMedia) continue;
                if (mutation.attributeName === 'href') {
                    if (target.matches(PEERS) || /themoviedb\.org\/|thetvdb\.com\//.test(mutation.oldValue || '')) peerIndexDirty = true;
                    if (isGoogle && wasMedia && !target.matches(LINK_SELECTOR)) queueRoot(document);
                }
                queueRoot(target);
                queueContainingKnownContainer(target);
                continue;
            }
            const heading = target?.closest?.(HEADING);
            if (googleHints && (hintSnippets.has(target) || (heading?.closest('a[href]') && !heading.closest(LINK_SELECTOR))
                || changed.some(node => isElementNode(node) && touchesSelector(node, RESULT_HINTS)))) {
                googleHints = null;
                queueRoot(target);
            }
            const peer = target?.closest?.(PEERS);
            if (usePeers && (peer || heading?.querySelector(PEERS) || changed.some(node => touchesSelector(node, PEERS)))) {
                peerIndexDirty = true;
                queueRoot(target);
            } else if (heading || changed.some(node => touchesSelector(node, LINK_SELECTOR + ', ' + HEADING))) {
                queueRoot(target?.closest?.(LINK_SELECTOR) || target);
            }
            // Restoring a duplicate's remaining owner needs a fresh candidate scan.
            if (isGoogle && mutation.removedNodes?.length && [...mutation.removedNodes].some(node => touchesSelector(node, LINK_SELECTOR))) {
                queueRoot(document);
            }
            queueContainingKnownContainer(target);
        }
    }

    if (loaderConfig.testMode === true
        && globalThis.__IMDB_RS_TEST_HOOK__
        && typeof globalThis.__IMDB_RS_TEST_HOOK__ === 'object') {
        Object.assign(globalThis.__IMDB_RS_TEST_HOOK__, {
            structuredDataTypes,
            currentPageReference,
            invalidateProvider,
            handleMutations,
            isOwnedNode,
            createProviderPageControl,
            buildExplicitPeerIndex,
            controlSignature,
            extractPageReference,
            extractMediaReference,
            findPlacementTarget,
            controlSearchScope,
            hasMatchingControlMetadata,
            hasTVEvidence,
            isAnchorNode,
            isDocumentNode,
            isElementNode,
            isMediaProviderDomain,
            mediaTypeFromStructuredTypes,
            normalizeComparableTitle,
            referenceKey,
            serviceTypes
        });
        return;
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
        invalidateProvider();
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

    const observer = new MutationObserver(handleMutations);
    observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: providerPage ? ['type'] : ['href', 'aria-label', 'title', 'itemtype'],
        attributeOldValue: !providerPage,
        characterData: true,
        childList: true,
        subtree: true
    });
    globalThis[INSTANCE_KEY] = Object.freeze({ observer, version: CORE_VERSION, refreshLibraryStatus() {
        // Detach older reads; their completion must not publish or clear newer work.
        libraryGeneration++;
        librarySnapshots.clear();
        libraryInFlight.clear();
        refreshLibraryStatus(true);
    } });
})();
