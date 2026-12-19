'use strict';

const { execFileSync } = require('node:child_process');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { pathToFileURL } = require('node:url');

const script = join(__dirname, '../scripts/check-shared-core-version.cjs');
const core = (version, body = '', runtime = version) =>
    `// ==UserScript==\n// @version ${version}\n// ==/UserScript==\nconst CORE_VERSION = '${runtime}';\n${body}\n`;

const gitIn = cwd => (...args) => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
}).trim();

function coreRepo(t, file, initial = core('1.2.3')) {
    const root = mkdtempSync(join(tmpdir(), 'shared-core-version-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const git = gitIn(repo);
    git('init', '-q', '--initial-branch=main');
    const record = (command, ...args) => {
        git('-c', 'user.name=Guard Test', '-c', 'user.email=guard@example.invalid',
            command, '--no-gpg-sign', '-qm', 'fixture', ...args);
        return git('rev-parse', 'HEAD');
    };
    const commit = files => {
        for (const [name, content] of Object.entries(files)) {
            const path = join(repo, name);
            mkdirSync(dirname(path), { recursive: true });
            if (content === null) rmSync(path);
            else writeFileSync(path, content);
        }
        git('add', '.');
        return record('commit');
    };
    const merge = branch => record('merge', '--no-ff', branch);
    const shallowClone = () => {
        const cwd = join(root, 'checkout');
        git('clone', '-q', '--depth=1', pathToFileURL(repo).href, cwd);
        return { cwd, git: gitIn(cwd) };
    };
    return { repo, git, commit, merge, shallowClone, base: commit({ [file]: initial }) };
}

module.exports = { coreRepo, core, script };
