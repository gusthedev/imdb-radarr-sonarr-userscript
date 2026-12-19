const { JSDOM } = require('jsdom');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'imdb-radarr-sonarr.user.js'), 'utf8');

function page(t, html, url) {
    const { window: w } = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
    t.after(() => w.close());
    const frames = [];
    w.requestAnimationFrame = fn => { frames.push(fn); return frames.length; };
    async function settle() {
        for (let i = 0; i < 20; i++) {
            await Promise.resolve();
            frames.splice(0).forEach(fn => fn());
        }
        assert.equal(frames.length, 0, 'mutation processing must settle');
    }
    return { w, frames, settle };
}

function setup(t, html, url, extra = {}, scriptSource = source) {
    const h = page(t, html, url);
    const { w } = h, timers = [];
    const setTimeout = w.setTimeout.bind(w);
    w.setTimeout = (fn, delay, ...args) => { timers.push(delay); return setTimeout(fn, delay, ...args); };
    w.IMDB_RS_CONFIG = { radarrBaseUrl: 'https://radarr.example.com', sonarrBaseUrl: 'https://sonarr.example.com', ...extra };
    let scans = 0;
    const query = w.document.querySelectorAll.bind(w.document);
    w.document.querySelectorAll = selector => { scans++; return query(selector); };
    w.eval(scriptSource);
    return { ...h, timers, scans: () => scans };
}

function providerButton(document) {
    return document.getElementById('imdb-rs-page-control')?.shadowRoot?.querySelector('button');
}

const actions = node => [...node.querySelectorAll('.mdblist-btn')].map(b => b.textContent);

function destination(button) {
    const w = button.ownerDocument.defaultView;
    const open = w.open;
    const calls = [];
    w.open = (...args) => calls.push(args);
    try { button.click(); } finally { w.open = open; }
    assert.equal(calls.length, 1);
    const [[url, target, features]] = calls;
    assert.deepEqual([target, features], ['_blank', 'noopener']);
    return url;
}

module.exports = { source, page, setup, actions, providerButton, destination };
